-- Phase 1 of #244. Install private tables and operator tools only.
-- Reconciliation is an explicit operation. This migration does not backfill.
begin;

create schema media_catalogue;
revoke all on schema media_catalogue from public, anon, authenticated, service_role;

create function media_catalogue.valid_title_details(details jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(details) = 'object' then not exists (
    select from jsonb_each(details) as field(key, value)
    where case field.key
      when 'title' then jsonb_typeof(value) <> 'string' or btrim(value #>> '{}') = ''
      when 'year' then value <> 'null' and not (value #>> '{}' ~ '^[0-9]{4}$' and jsonb_typeof(value) = 'number')
      when 'runtime' then value <> 'null' and not (value #>> '{}' ~ '^[1-9][0-9]*$' and jsonb_typeof(value) = 'number')
      when 'genres' then case when jsonb_typeof(value) = 'array'
        then exists (select from jsonb_array_elements(value) as genre(entry) where jsonb_typeof(entry) not in ('string', 'null'))
        else true end
      when 'alternate_titles' then case when jsonb_typeof(value) = 'array'
        then exists (select from jsonb_array_elements(value) as title(entry) where jsonb_typeof(entry) <> 'string')
        else true end
      else field.key not in ('creator', 'director', 'description', 'poster_url')
        or jsonb_typeof(value) not in ('string', 'null')
    end
  ) else false end;
$$;

create table media_catalogue.media_titles (
  id uuid primary key default gen_random_uuid(),
  media_type public.media_type not null,
  -- A provisional title reserves the legacy UUID for reproducible rehearsal.
  -- No private user description or artwork is promoted to canonical defaults.
  provisional_item_id uuid unique,
  defaults jsonb not null default '{}',
  created_at timestamptz not null default statement_timestamp(),
  unique (id, media_type),
  check (media_catalogue.valid_title_details(defaults)),
  check ((provisional_item_id is not null and provisional_item_id = id and defaults = '{}')
    or (provisional_item_id is null and defaults ? 'title'))
);

create function media_catalogue.valid_provider_key(
  kind public.media_type, provider text, work_id text
)
returns boolean language sql immutable strict set search_path = '' as $$
  select case provider
    when 'tmdb' then kind in ('film', 'television') and work_id ~ '^[1-9][0-9]{0,9}$'
    when 'imdb' then kind in ('film', 'television') and work_id ~ '^tt[0-9]{1,20}$'
    when 'open_library_work' then kind = 'book' and work_id ~ '^[1-9][0-9]{0,19}W$'
    else false
  end;
$$;

create table media_catalogue.title_identities (
  media_type public.media_type not null,
  provider text not null,
  work_id text not null,
  title_id uuid not null,
  evidence_ref text not null check (btrim(evidence_ref) <> ''),
  recorded_by name not null default current_user,
  recorded_at timestamptz not null default statement_timestamp(),
  primary key (media_type, provider, work_id),
  unique (title_id, provider),
  foreign key (title_id, media_type) references media_catalogue.media_titles (id, media_type),
  check (media_catalogue.valid_provider_key(media_type, provider, work_id))
);

create table media_catalogue.user_media_titles (
  user_id uuid not null,
  title_id uuid not null references media_catalogue.media_titles (id),
  metadata_overrides jsonb not null default '{}',
  star_rating numeric(2,1),
  rating_status text not null default 'unrated',
  primary key (user_id, title_id),
  check (media_catalogue.valid_title_details(metadata_overrides)),
  check (rating_status in ('unrated', 'consistent', 'conflict')),
  check (star_rating is null or star_rating between 0.5 and 5 and mod(star_rating * 2, 1) = 0),
  check ((star_rating is not null) = (rating_status = 'consistent'))
);

-- Each explicit review records the exact source identity evidence examined.
-- No FK to legacy tables may change their delete behavior in Phase 1.
create table media_catalogue.reviewed_links (
  item_id uuid primary key,
  title_id uuid not null references media_catalogue.media_titles (id),
  expected_evidence jsonb not null check (jsonb_typeof(expected_evidence) = 'object'),
  evidence_ref text not null check (btrim(evidence_ref) <> ''),
  reviewed_by name not null default current_user,
  reviewed_at timestamptz not null default statement_timestamp()
);

create table media_catalogue.item_map (
  item_id uuid primary key,
  user_id uuid not null,
  title_id uuid not null,
  legacy_evidence jsonb not null,
  legacy_details jsonb not null,
  legacy_star_rating numeric(2,1),
  review_evidence jsonb,
  mapped_at timestamptz not null default statement_timestamp(),
  foreign key (user_id, title_id) references media_catalogue.user_media_titles (user_id, title_id)
);
create index item_map_by_version on media_catalogue.item_map (user_id, title_id);

create table media_catalogue.reconciliation_conflicts (
  item_id uuid not null references media_catalogue.item_map (item_id),
  kind text not null check (kind in ('unresolved_identity', 'metadata_disagreement', 'rating_disagreement', 'source_drift')),
  evidence jsonb not null,
  recorded_at timestamptz not null default statement_timestamp(),
  primary key (item_id, kind)
);

alter table media_catalogue.media_titles enable row level security;
alter table media_catalogue.title_identities enable row level security;
alter table media_catalogue.user_media_titles enable row level security;
alter table media_catalogue.reviewed_links enable row level security;
alter table media_catalogue.item_map enable row level security;
alter table media_catalogue.reconciliation_conflicts enable row level security;

-- Operator-only registration. A typed key always resolves to the same title.
-- Adding an independently verified cross-provider alias requires naming the title.
create function media_catalogue.register_verified_title(
  kind public.media_type, provider_name text, provider_work_id text,
  canonical_defaults jsonb, source_reference text, alias_for uuid default null
)
returns uuid language plpgsql volatile set search_path = '' as $$
declare
  registered_id uuid;
begin
  if media_catalogue.valid_provider_key(kind, provider_name, provider_work_id) is not true
    or media_catalogue.valid_title_details(canonical_defaults) is not true
    or not canonical_defaults ? 'title'
    or nullif(btrim(source_reference), '') is null
  then
    raise exception 'A typed provider work key, canonical title details and evidence reference are required';
  end if;

  perform pg_advisory_xact_lock(244, 1);
  select i.title_id into registered_id
  from media_catalogue.title_identities i
  where (i.media_type, i.provider, i.work_id) = (kind, provider_name, provider_work_id);
  if found then
    if (alias_for is not null and registered_id <> alias_for) or not exists (
      select from media_catalogue.media_titles t
      where t.id = registered_id and t.provisional_item_id is null and t.defaults = canonical_defaults
    ) then
      raise exception 'This provider key already has a different reviewed registration';
    end if;
    return registered_id;
  end if;

  if alias_for is null then
    insert into media_catalogue.media_titles (media_type, defaults)
    values (kind, canonical_defaults) returning id into registered_id;
  else
    select t.id into strict registered_id from media_catalogue.media_titles t
    where t.id = alias_for and t.media_type = kind and t.provisional_item_id is null and t.defaults = canonical_defaults;
  end if;

  insert into media_catalogue.title_identities (media_type, provider, work_id, title_id, evidence_ref)
  values (kind, provider_name, provider_work_id, registered_id, source_reference);
  return registered_id;
end;
$$;

-- Keep original type/title/year/credits and raw provider payload together.
-- The legacy normalizer is useful for hints, but each recognized alias is
-- parsed separately so conflicting values cannot be hidden by COALESCE.
create view media_catalogue.legacy_evidence with (security_invoker = true) as
select m.id as item_id, c.owner_id as user_id, m.type as media_type, m.star_rating,
  jsonb_build_object(
    'collection_id', m.collection_id, 'contributor_id', m.contributor_id, 'created_epoch', extract(epoch from m.created_at),
    'type', m.type, 'title', m.title, 'year', m.year, 'creator', m.creator, 'director', m.director,
    'external_ids', m.external_ids
  ) as identity_evidence,
  jsonb_build_object(
    'title', m.title, 'year', m.year, 'creator', m.creator, 'director', m.director,
    'description', m.description, 'poster_url', m.poster_url, 'genres', m.genres, 'runtime', m.runtime
  ) as details,
  public.media_reaction_work_key(m.type::text, m.title, m.year::integer) as legacy_work_key,
  public.media_social_provider_ids(m.type::text, m.external_ids) as provider_hints,
  coalesce(claims.keys, '[]'::jsonb) as work_claims
from public.media_items m
join public.collections c on c.id = m.collection_id
cross join lateral (
  select jsonb_agg(jsonb_build_object('provider', parsed.provider, 'work_id', parsed.work_id)
    order by parsed.provider, parsed.work_id) as keys
  from (
    select distinct a.provider, case
      when a.provider = 'tmdb' and jsonb_typeof(a.raw) = 'object' and a.raw ? 'type'
        and a.raw->>'type' is distinct from (case m.type when 'film' then 'movie' when 'television' then 'tv' end)
      then null
      else ids.claims->>a.provider
    end as work_id
    from (values
      ('tmdb', 'tmdb', m.external_ids->'tmdb'),
      ('tmdb', 'tmdb', m.external_ids->'tmdb_id'),
      ('tmdb', 'tmdb', m.external_ids->'tmdb'->'id'),
      ('tmdb', 'tmdb', m.external_ids->'tmdb_id'->'id'),
      ('imdb', 'imdb', m.external_ids->'imdb'),
      ('imdb', 'imdb', m.external_ids->'imdb_id'),
      ('open_library_work', 'open_library', m.external_ids->'open_library'),
      ('open_library_work', 'open_library', m.external_ids->'openlibrary'),
      ('open_library_work', 'open_library', m.external_ids->'open_library_id')
    ) as a(provider, legacy_key, raw)
    cross join lateral (
      select public.media_social_provider_ids(m.type::text, jsonb_build_object(a.legacy_key, a.raw)) as claims
    ) ids
    where a.raw is not null and a.raw <> 'null'
      and (a.provider <> 'open_library_work' or not ids.claims ? 'open_library_edition')
  ) parsed
) claims;

create function media_catalogue.reconcile_legacy()
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  new_links bigint;
  new_conflicts bigint;
  added_conflicts bigint;
begin
  perform pg_advisory_xact_lock(244, 1);
  lock table public.collections, public.media_items, media_catalogue.reviewed_links in share mode;
  if exists (
    select from public.media_items m left join public.collections c on c.id = m.collection_id where c.id is null
  ) then
    raise exception 'Legacy media without a collection cannot be mapped safely';
  end if;

  create temporary table pg_temp.canonical_title_candidates on commit drop as
  select e.*, t.id as verified_id,
    case when t.id is not null then to_jsonb(r) end as review_evidence,
    case when t.id is not null then null
      when r.item_id is null then 'review_required'
      when r.expected_evidence <> e.identity_evidence then 'review_evidence_changed'
      else 'conflicting_or_unverified_work_claim'
    end as unresolved_reason,
    count(*) over (partition by e.legacy_work_key) as same_legacy_key_count
  from media_catalogue.legacy_evidence e
  left join media_catalogue.reviewed_links r on r.item_id = e.item_id
  left join media_catalogue.media_titles t on t.id = r.title_id and t.media_type = e.media_type
    and t.provisional_item_id is null and r.expected_evidence = e.identity_evidence
    and exists (select from media_catalogue.title_identities i where i.title_id = t.id)
    and not exists (
      select from jsonb_to_recordset(e.work_claims) as claim(provider text, work_id text)
      where not exists (
        select from media_catalogue.title_identities i
        where i.title_id = t.id and i.provider = claim.provider and i.work_id = claim.work_id
      )
    );

  insert into media_catalogue.media_titles (id, media_type, provisional_item_id)
  select e.item_id, e.media_type, e.item_id
  from pg_temp.canonical_title_candidates e
  left join media_catalogue.item_map old on old.item_id = e.item_id
  where e.verified_id is null and old.item_id is null
  on conflict (id) do nothing;

  if exists (
    select from pg_temp.canonical_title_candidates e
    join media_catalogue.media_titles t on t.id = e.item_id
    where e.verified_id is null and (t.provisional_item_id, t.media_type) is distinct from (e.item_id, e.media_type)
      and not exists (select from media_catalogue.item_map old where old.item_id = e.item_id)
  ) then
    raise exception 'Legacy item UUID collides with a different registered title';
  end if;

  insert into media_catalogue.user_media_titles (user_id, title_id)
  select distinct e.user_id, coalesce(e.verified_id, e.item_id)
  from pg_temp.canonical_title_candidates e
  where not exists (select from media_catalogue.item_map old where old.item_id = e.item_id)
  on conflict do nothing;

  with inserted as (
    insert into media_catalogue.item_map (
      item_id, user_id, title_id, legacy_evidence, legacy_details, legacy_star_rating, review_evidence
    )
    select e.item_id, e.user_id, coalesce(e.verified_id, e.item_id), e.identity_evidence,
      e.details, e.star_rating, e.review_evidence
    from pg_temp.canonical_title_candidates e
    on conflict (item_id) do nothing
    returning item_id
  )
  select count(*) into new_links from inserted;

  insert into media_catalogue.reconciliation_conflicts (item_id, kind, evidence)
  select e.item_id, 'unresolved_identity', jsonb_build_object(
    'reason', e.unresolved_reason, 'legacy_work_key', e.legacy_work_key,
    'same_legacy_key_count', e.same_legacy_key_count, 'provider_hints', e.provider_hints,
    'work_claims', e.work_claims, 'reviewed_title_id', r.title_id
  )
  from pg_temp.canonical_title_candidates e
  join media_catalogue.item_map source on source.item_id = e.item_id
  join media_catalogue.media_titles t on t.id = source.title_id and t.provisional_item_id is not null
  left join media_catalogue.reviewed_links r on r.item_id = e.item_id
  where e.unresolved_reason is not null
  on conflict do nothing;
  get diagnostics new_conflicts = row_count;

  insert into media_catalogue.reconciliation_conflicts (item_id, kind, evidence)
  select original.item_id, 'source_drift', jsonb_build_object(
    'source_missing', e.item_id is null, 'owner_changed', original.user_id is distinct from e.user_id,
    'observed_evidence', e.identity_evidence, 'observed_details', e.details, 'observed_star_rating', e.star_rating,
    'observed_title_id', coalesce(e.verified_id, e.item_id)
  )
  from media_catalogue.item_map original
  left join pg_temp.canonical_title_candidates e on e.item_id = original.item_id
  where (original.user_id, original.title_id, original.legacy_evidence, original.legacy_details, original.legacy_star_rating)
    is distinct from (e.user_id, coalesce(e.verified_id, e.item_id), e.identity_evidence, e.details, e.star_rating)
  on conflict do nothing;
  get diagnostics added_conflicts = row_count;
  new_conflicts := new_conflicts + added_conflicts;

  -- SQL NULL ratings and JSON null field values participate in comparison.
  -- Use the value only after establishing agreement across all mapped entries.
  create temporary table pg_temp.canonical_title_versions on commit drop as
  with ratings as (
    select user_id, title_id, count(distinct legacy_star_rating)
        + (count(*) filter (where legacy_star_rating is null) > 0)::integer as distinct_ratings,
      max(legacy_star_rating) as agreed_rating
    from media_catalogue.item_map group by user_id, title_id
  ), fields as (
    select m.user_id, m.title_id, field.key, count(distinct field.value) as value_count,
      min(field.value::text)::jsonb as agreed_value
    from media_catalogue.item_map m cross join lateral jsonb_each(m.legacy_details) as field(key, value)
    group by m.user_id, m.title_id, field.key
  )
  select r.user_id, r.title_id, r.distinct_ratings, r.agreed_rating,
    coalesce(jsonb_object_agg(f.key, f.agreed_value) filter (where f.value_count = 1), '{}'::jsonb) as agreed_overrides,
    coalesce(jsonb_agg(f.key order by f.key) filter (where f.value_count > 1), '[]'::jsonb) as disputed_fields
  from ratings r join fields f using (user_id, title_id)
  group by r.user_id, r.title_id, r.distinct_ratings, r.agreed_rating;

  update media_catalogue.user_media_titles v
  set metadata_overrides = proposed.agreed_overrides, star_rating = proposed.star_rating,
      rating_status = proposed.rating_status
  from (
    select user_id, title_id, agreed_overrides,
      case when distinct_ratings = 1 then agreed_rating end as star_rating,
      case when distinct_ratings > 1 then 'conflict'
        when agreed_rating is not null then 'consistent' else 'unrated' end as rating_status
    from pg_temp.canonical_title_versions
  ) proposed
  where (v.user_id, v.title_id) = (proposed.user_id, proposed.title_id)
    and (v.metadata_overrides, v.star_rating, v.rating_status)
    is distinct from (proposed.agreed_overrides, proposed.star_rating, proposed.rating_status);

  insert into media_catalogue.reconciliation_conflicts (item_id, kind, evidence)
  select m.item_id, issue.kind, issue.evidence
  from media_catalogue.item_map m join pg_temp.canonical_title_versions v using (user_id, title_id)
  cross join lateral (
    select 'metadata_disagreement' as kind, jsonb_build_object('fields', v.disputed_fields) as evidence
    where v.disputed_fields <> '[]'::jsonb
    union all
    select 'rating_disagreement', jsonb_build_object('distinct_ratings', v.distinct_ratings)
    where v.distinct_ratings > 1
  ) issue
  on conflict do nothing;
  get diagnostics added_conflicts = row_count;
  new_conflicts := new_conflicts + added_conflicts;

  drop table pg_temp.canonical_title_versions, pg_temp.canonical_title_candidates;
  return jsonb_build_object('new_links', new_links, 'new_conflicts', new_conflicts);
end;
$$;

revoke all on all tables in schema media_catalogue from public, anon, authenticated, service_role;
revoke all on all functions in schema media_catalogue from public, anon, authenticated, service_role;

commit;
