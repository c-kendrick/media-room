begin;

insert into public.home_feature_flags(id) values ('wrapped_archive');

create schema wrapped_history;
revoke all on schema wrapped_history from public, anon, authenticated, service_role;

create table wrapped_history.cutover (
  year integer primary key,
  boundary_at timestamptz not null,
  baseline_at timestamptz not null,
  baseline_xid pg_snapshot not null,
  boundary_recorded_at timestamptz,
  journal_entries bigint,
  applied_entries bigint,
  last_commit_at timestamptz,
  state_digest text
);

create table wrapped_history.state_rows (
  source_table text not null,
  row_key jsonb not null,
  row_data jsonb not null,
  primary key (source_table, row_key)
);

create table wrapped_history.journal (
  revision bigint generated always as identity primary key,
  transaction_id xid8 not null,
  source_table text not null,
  row_key jsonb not null,
  row_data jsonb,
  committed_at timestamptz
);

create table wrapped_history.edition_payloads (
  year integer not null references wrapped_history.cutover,
  club_id uuid not null,
  -- The nil UUID identifies the club edition. Each private edition has its own owner key.
  audience_id uuid not null,
  revision integer not null check (revision >= 1),
  payload jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  corrected_by text,
  correction_reason text,
  primary key (year, club_id, audience_id, revision)
);

revoke all on all tables in schema wrapped_history from public, anon, authenticated, service_role;

create function wrapped_history.project_row(data jsonb, fields text[])
returns jsonb language sql immutable strict set search_path = '' as $$
  select jsonb_object_agg(field, data -> field) from unnest(fields) as field;
$$;

create function wrapped_history.journal_source()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  boundary timestamptz;
  before_row jsonb;
  after_row jsonb;
  before_key jsonb;
  after_key jsonb;
  keys text[] := string_to_array(tg_argv[0], ',');
  fields text[] := string_to_array(tg_argv[1], ',');
begin
  select boundary_at into boundary from wrapped_history.cutover where year = 2026;
  -- Changes that reach their trigger at or after midnight cannot commit before it.
  if clock_timestamp() >= boundary then return null; end if;

  if tg_op <> 'INSERT' then
    before_row := wrapped_history.project_row(to_jsonb(old), fields);
    before_key := wrapped_history.project_row(before_row, keys);
  end if;
  if tg_op <> 'DELETE' then
    after_row := wrapped_history.project_row(to_jsonb(new), fields);
    after_key := wrapped_history.project_row(after_row, keys);
  end if;
  if before_row is not distinct from after_row then return null; end if;

  if before_key is not null and before_key is distinct from after_key then
    insert into wrapped_history.journal(transaction_id, source_table, row_key)
    values (pg_current_xact_id(), tg_table_name, before_key);
  end if;
  if after_key is not null then
    insert into wrapped_history.journal(transaction_id, source_table, row_key, row_data)
    values (pg_current_xact_id(), tg_table_name, after_key, after_row);
  end if;
  return null;
end;
$$;

create function wrapped_history.guard_source_truncate()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if clock_timestamp() < (select boundary_at from wrapped_history.cutover where year = 2026) then
    raise exception 'Wrapped 2026 capture requires row-level catalogue changes until the boundary.';
  end if;
  return null;
end;
$$;

-- Lock all input tables while installing the baseline and triggers. This is the
-- only time capture needs to hold write locks on the live catalogue tables.
lock table public.clubs, public.club_memberships, public.profiles, public.collections,
  public.libraries, public.shelves, public.shelf_media_items, public.media_items, public.media_interest,
  public.media_reactions, public.media_social_reaction_sources, public.wrapped_shelf_sources in share row exclusive mode;

do $$
declare
  boundary constant timestamptz := timestamp '2027-01-01 00:00' at time zone 'Australia/Sydney';
  input record;
begin
  if current_setting('track_commit_timestamp') <> 'on' then
    raise exception 'Enable track_commit_timestamp and restart PostgreSQL before installing Wrapped 2026 capture.';
  end if;
  if clock_timestamp() >= boundary then
    raise exception 'Wrapped 2026 baseline must be installed before the Sydney year boundary.';
  end if;

  insert into wrapped_history.cutover(year, boundary_at, baseline_at, baseline_xid)
  values (2026, boundary, clock_timestamp(), pg_current_snapshot());

  for input in select * from (values
    ('clubs', 'id', 'id,name'),
    ('club_memberships', 'club_id,user_id', 'club_id,user_id'),
    ('profiles', 'id', 'id,username,display_name,approved_at,rejected_at,deactivated_at'),
    ('collections', 'id', 'id,owner_id'),
    ('libraries', 'id', 'id,name,collection_id,deleted_at'),
    ('shelves', 'id', 'id,name,library_id,section,deleted_at,show_in_main_watchlist'),
    ('shelf_media_items', 'shelf_id,media_item_id', 'shelf_id,media_item_id'),
    ('media_items', 'id', 'id,collection_id,library_id,title,type,year,poster_url,format,platforms,genres,creator,director,owned,logged_on,runtime,star_rating,external_ids,updated_at,created_at,deleted_at'),
    ('media_interest', 'media_item_id,user_id', 'media_item_id,user_id'),
    ('media_reactions', 'user_id,kind,work_key', 'user_id,kind,work_key,state'),
    ('media_social_reaction_sources', 'user_id,kind,work_key', 'user_id,kind,work_key,media_item_id'),
    ('wrapped_shelf_sources', 'shelf_id,classification,history_year', 'shelf_id,classification,history_year')
  ) as sources(name, keys, fields) loop
    execute format(
      'insert into wrapped_history.state_rows select %L, wrapped_history.project_row(to_jsonb(r), string_to_array(%L, '','')),
       wrapped_history.project_row(to_jsonb(r), string_to_array(%L, '','')) from public.%I r',
      input.name, input.keys, input.fields, input.name);
    execute format(
      'create trigger wrapped_2026_capture after insert or update or delete on public.%I for each row
       execute function wrapped_history.journal_source(%L, %L)',
      input.name, input.keys, input.fields);
    execute format(
      'create trigger wrapped_2026_guard_truncate before truncate on public.%I for each statement
       execute function wrapped_history.guard_source_truncate()', input.name);
    execute format(
      'create view wrapped_history.%I as select r.* from wrapped_history.state_rows s
       cross join lateral jsonb_populate_record(null::public.%I, s.row_data) r where s.source_table = %L',
      input.name, input.name, input.name);
  end loop;
end;
$$;

-- Input contract v1. Use only the preserved boundary rows here.
create function wrapped_history.build_payload_2026(target_club_id uuid, personal_owner uuid, boundary timestamptz)
returns jsonb language sql stable set search_path = '' as $$
  with people as materialized (
    select p.id, coalesce(nullif(p.display_name, ''), p.username) as name
    from wrapped_history.club_memberships cm join wrapped_history.profiles p on p.id = cm.user_id
    where cm.club_id = target_club_id and p.approved_at is not null and p.rejected_at is null and p.deactivated_at is null
  ), collections as materialized (
    select c.id, c.owner_id from wrapped_history.collections c join people p on p.id = c.owner_id
  ), libraries as materialized (
    select l.id, l.name, c.owner_id from wrapped_history.libraries l join collections c on c.id = l.collection_id
    where l.deleted_at is null
  ), private_shelves as materialized (
    select s.id from wrapped_history.shelves s join libraries l on l.id = s.library_id
    where s.deleted_at is null and (s.name ~* '(^|[^[:alpha:]])private([^[:alpha:]]|$)' or exists (
      select 1 from wrapped_history.wrapped_shelf_sources x where x.shelf_id = s.id and x.classification = 'private'
    ))
  ), shelves as materialized (
    select s.id, s.name, s.library_id, l.owner_id, private.id is not null as personal,
      s.show_in_main_watchlist and s.section = 'screen' and private.id is null as included
    from wrapped_history.shelves s join libraries l on l.id = s.library_id
    left join private_shelves private on private.id = s.id
    where s.deleted_at is null and (l.owner_id = personal_owner or private.id is null)
  ), items as materialized (
    select jsonb_populate_record(null::public.media_items, to_jsonb(m)) as item, m.id, m.type, l.owner_id, privacy.personal,
      public.media_reaction_work_key(m.type::text, m.title, null) as title_key,
      public.media_reaction_work_key(m.type::text, m.title, m.year::integer) as reaction_key,
      public.media_social_provider_ids(m.type::text, m.external_ids) as providers
    from wrapped_history.media_items m join libraries l on l.id = m.library_id
    cross join lateral (select exists (
      select 1 from wrapped_history.shelf_media_items sm join private_shelves s on s.id = sm.shelf_id
      where sm.media_item_id = m.id
    ) as personal) privacy
    where m.deleted_at is null
      and (l.owner_id = personal_owner or not privacy.personal)
  ), providers as materialized (
    select i.id, i.type, p.key, p.value
    from items i cross join lateral jsonb_each_text(i.providers) p
  ), pairs as (
    select a.id as a, b.id as b from items a join items b on a.id < b.id and a.title_key = b.title_key
    union
    select a.id, b.id from providers a join providers b on a.id < b.id and a.type = b.type and a.key = b.key and a.value = b.value
  ), matches as (
    select p.a, p.b, public.media_social_match_rank(a.item, b.item) as rank
    from pairs p join items a on a.id = p.a join items b on b.id = p.b
  ), memberships as (
    select m.shelf_id, m.media_item_id from wrapped_history.shelf_media_items m
    join shelves s on s.id = m.shelf_id join items i on i.id = m.media_item_id and i.owner_id = s.owner_id
  ), reactions as (
    select r.user_id, r.kind, r.work_key, coalesce(source.media_item_id, fallback.id) as item_id
    from wrapped_history.media_reactions r join people p on p.id = r.user_id
    left join wrapped_history.media_social_reaction_sources source using (user_id, kind, work_key)
    left join lateral (
      select i.id from items i where i.reaction_key = r.work_key and i.owner_id = r.user_id
      order by i.id limit 1
    ) fallback on source.media_item_id is null
    where r.state = 'active'
      and exists (select 1 from items i where i.id = coalesce(source.media_item_id, fallback.id))
  )
  select jsonb_build_object(
    'schemaVersion', 1, 'year', 2026, 'generatedAt', boundary, 'historical', true,
    'clubName', (select name from wrapped_history.clubs where id = target_club_id),
    'presentationVersion', 1,
    'members', coalesce((select jsonb_agg(to_jsonb(p) order by p.name, p.id) from people p), '[]'::jsonb),
    'libraries', coalesce((select jsonb_agg(to_jsonb(l) order by l.name, l.id) from libraries l), '[]'::jsonb),
    'shelves', coalesce((select jsonb_agg(to_jsonb(s) order by s.name, s.id) from shelves s), '[]'::jsonb),
    'sources', coalesce((select jsonb_agg(to_jsonb(w) order by w.shelf_id, w.classification, w.history_year)
      from wrapped_history.wrapped_shelf_sources w join shelves s on s.id = w.shelf_id where w.classification <> 'private'), '[]'::jsonb),
    'memberships', coalesce((select jsonb_agg(to_jsonb(m) order by m.shelf_id, m.media_item_id) from memberships m), '[]'::jsonb),
    'matches', coalesce((select jsonb_agg(jsonb_build_array(m.a, m.b, m.rank) order by m.rank desc, m.a, m.b)
      from matches m where m.rank > 0), '[]'::jsonb),
    'reactions', coalesce((select jsonb_agg(to_jsonb(r) order by r.user_id, r.kind, r.item_id) from reactions r), '[]'::jsonb),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
      'id', i.id, 'owner_id', i.owner_id, 'collection_id', (i.item).collection_id, 'personal', i.personal,
      'watchlist_candidate', exists (
        select 1 from wrapped_history.media_interest mi join people voter on voter.id = mi.user_id where mi.media_item_id = i.id
      ), 'library_id', (i.item).library_id, 'title', (i.item).title,
      'type', i.type, 'year', (i.item).year, 'poster_url', (i.item).poster_url, 'format', (i.item).format,
      'platforms', (i.item).platforms, 'genres', (i.item).genres, 'creator', (i.item).creator,
      'director', (i.item).director, 'owned', (i.item).owned, 'logged_on', (i.item).logged_on,
      'runtime', (i.item).runtime, 'star_rating', (i.item).star_rating, 'providers', i.providers,
      'updated_at', (i.item).updated_at, 'created_at', (i.item).created_at
    ) order by i.id) from items i), '[]'::jsonb)
  )
$$;

-- Before midnight, pin commit timestamps while PostgreSQL still retains them.
-- At/after midnight, the table lock waits for all in-flight journal writers.
-- A transaction spanning midnight is excluded as a unit by its commit stamp.
create function wrapped_history.advance_2026()
returns text language plpgsql security definer set search_path = '' as $$
declare
  cutover wrapped_history.cutover;
  finalize boolean;
  last_state_digest text;
begin
  if not pg_try_advisory_xact_lock(2026, 1217) then return 'busy'; end if;
  select * into strict cutover from wrapped_history.cutover where year = 2026;
  if cutover.boundary_recorded_at is not null then return 'finalized'; end if;

  if current_setting('track_commit_timestamp') <> 'on' then
    raise exception 'PostgreSQL commit timestamps must remain enabled until Wrapped 2026 is finalized.';
  end if;

  finalize := clock_timestamp() >= cutover.boundary_at;
  if finalize then
    lock table wrapped_history.journal in share mode;
  end if;
  update wrapped_history.journal
    set committed_at = pg_xact_commit_timestamp(transaction_id::xid)
    where committed_at is null;

  if exists (select 1 from wrapped_history.journal where committed_at is null) then
    raise exception 'Missing transaction commit timestamps. The year-end state cannot be certified.';
  end if;
  if not finalize then return 'armed'; end if;

  -- A primary-key value is serialized by the live table. The revision order
  -- preserves multiple updates to the same key, including within one transaction.
  delete from wrapped_history.state_rows r
    using (
      select distinct on (source_table, row_key) source_table, row_key, row_data
      from wrapped_history.journal where committed_at < cutover.boundary_at
      order by source_table, row_key, revision desc
    ) last_change
    where last_change.row_data is null
      and (r.source_table, r.row_key) = (last_change.source_table, last_change.row_key);

  insert into wrapped_history.state_rows
    select source_table, row_key, row_data from (
      select distinct on (source_table, row_key) source_table, row_key, row_data
      from wrapped_history.journal where committed_at < cutover.boundary_at
      order by source_table, row_key, revision desc
    ) last_change where row_data is not null
  on conflict (source_table, row_key) do update set row_data = excluded.row_data;

  select encode(sha256(convert_to(coalesce(string_agg(
    encode(sha256(convert_to(jsonb_build_array(source_table, row_key, row_data)::text, 'UTF8')), 'hex'),
    '' order by source_table, row_key), ''), 'UTF8')), 'hex')
  into last_state_digest from wrapped_history.state_rows;

  with eligible as (
    select cl.id as club_id, p.id as owner_id
    from wrapped_history.clubs cl
    join wrapped_history.club_memberships cm on cm.club_id = cl.id
    join wrapped_history.profiles p on p.id = cm.user_id
    where p.approved_at is not null and p.rejected_at is null and p.deactivated_at is null
  ), scopes as (
    select club_id, owner_id from eligible
    union
    select club_id, '00000000-0000-0000-0000-000000000000'::uuid from eligible
  )
  insert into wrapped_history.edition_payloads(year, club_id, audience_id, revision, payload)
  select 2026, club_id, owner_id, 1,
    wrapped_history.build_payload_2026(club_id, owner_id, cutover.boundary_at)
  from scopes;

  update wrapped_history.cutover as recorded
  set boundary_recorded_at = clock_timestamp(),
      journal_entries = (select count(*) from wrapped_history.journal),
      applied_entries = (select count(*) from wrapped_history.journal where committed_at < cutover.boundary_at),
      last_commit_at = (select max(committed_at) from wrapped_history.journal where committed_at < cutover.boundary_at),
      state_digest = last_state_digest
  where recorded.year = 2026;
  return 'finalized';
end;
$$;

-- Editions are original historical aggregates. If a contributor or source has
-- since become restricted, withhold the complete edition and its aggregates.
create function wrapped_history.read_edition(target_club_id uuid, edition_year integer)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  actor uuid := auth.uid();
  edition wrapped_history.edition_payloads;
begin
  if not public.can_open_seasonal_club(target_club_id) then
    raise insufficient_privilege using message = 'An active member of this club is required.';
  end if;

  select * into edition from wrapped_history.edition_payloads e
  where e.year = edition_year and e.club_id = target_club_id
    and e.audience_id in (actor, '00000000-0000-0000-0000-000000000000'::uuid)
  order by (e.audience_id = actor) desc, e.revision desc limit 1;

  if edition.payload is null then return null; end if;
  if exists (
    select 1 from jsonb_to_recordset(edition.payload -> 'members') archived(id uuid)
    where not public.profile_is_active(archived.id) or not exists (
      select 1 from public.club_memberships cm where cm.club_id = target_club_id and cm.user_id = archived.id
    )
  ) or exists (
    select 1 from jsonb_to_recordset(edition.payload -> 'libraries') archived(id uuid)
    join public.libraries l on l.id = archived.id
    where not public.can_view_collection(l.collection_id)
  ) or exists (
    select 1 from jsonb_to_recordset(edition.payload -> 'items') archived(id uuid, collection_id uuid, owner_id uuid)
    where not public.can_view_collection(archived.collection_id) or (
      archived.owner_id <> actor and exists (
        select 1 from public.shelf_media_items sm join public.shelves s on s.id = sm.shelf_id
        where sm.media_item_id = archived.id and s.deleted_at is null
          and (s.name ~* '(^|[^[:alpha:]])private([^[:alpha:]]|$)' or exists (
            select 1 from public.wrapped_shelf_sources cfg where cfg.shelf_id = s.id and cfg.classification = 'private'
          ))
      )
    )
  ) or exists (
    select 1 from jsonb_to_recordset(edition.payload -> 'shelves') archived(id uuid, owner_id uuid)
    join public.shelves s on s.id = archived.id
    where archived.owner_id <> actor and s.deleted_at is null
      and (s.name ~* '(^|[^[:alpha:]])private([^[:alpha:]]|$)' or exists (
        select 1 from public.wrapped_shelf_sources cfg where cfg.shelf_id = s.id and cfg.classification = 'private'
      ))
  ) then
    raise insufficient_privilege using message = 'Current club or collection permissions restrict access to this edition.';
  end if;
  return edition.payload || jsonb_build_object('revision', edition.revision);
end;
$$;

alter function public.load_wrapped_2026(uuid,boolean) rename to load_wrapped_2026_live;
revoke all on function public.load_wrapped_2026_live(uuid,boolean) from public, anon, authenticated, service_role;

create function public.load_wrapped_2026(target_club_id uuid, device_preview boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  edition jsonb;
begin
  if not public.can_open_seasonal_club(target_club_id)
    or not public.feature_available('wrapped_2026', device_preview) then
    raise insufficient_privilege using message = 'Wrapped is unavailable for this account or club.';
  end if;
  if statement_timestamp() < (select boundary_at from wrapped_history.cutover where year = 2026) then
    return public.load_wrapped_2026_live(target_club_id, device_preview);
  end if;
  edition := wrapped_history.read_edition(target_club_id, 2026);
  return coalesce(edition, '{"finalizing":true}'::jsonb);
end;
$$;

create function public.list_wrapped_archive(target_club_id uuid, device_preview boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.can_open_seasonal_club(target_club_id)
    or not public.feature_available('wrapped_archive', device_preview) then
    raise insufficient_privilege using message = 'The archive is unavailable for this account or club.';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object('year', e.year, 'clubName', e.payload ->> 'clubName')
      order by e.year desc), '[]'::jsonb)
    from wrapped_history.edition_payloads e
    where e.club_id = target_club_id and e.revision = 1
      and e.audience_id = '00000000-0000-0000-0000-000000000000'::uuid
  );
end;
$$;

create function public.load_wrapped_archive(target_club_id uuid, edition_year integer, device_preview boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.feature_available('wrapped_archive', device_preview) then
    raise insufficient_privilege using message = 'The archive is unavailable for this account or club.';
  end if;
  return wrapped_history.read_edition(target_club_id, edition_year);
end;
$$;

revoke all on function public.load_wrapped_2026(uuid,boolean),
  public.list_wrapped_archive(uuid,boolean), public.load_wrapped_archive(uuid,integer,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.load_wrapped_2026(uuid,boolean),
  public.list_wrapped_archive(uuid,boolean), public.load_wrapped_archive(uuid,integer,boolean) to authenticated;

-- Database-administrator workflow for a verified data error. The original
-- revision remains available for audit. No live collection is consulted.
create function wrapped_history.correct_2026_rating(
  target_club_id uuid, item_id uuid, corrected_rating numeric, reason text
)
returns integer language plpgsql set search_path = '' as $$
declare
  changed integer;
begin
  if coalesce(length(btrim(reason)), 0) < 12 then
    raise invalid_parameter_value using message = 'Provide a reason and supporting reference for the correction.';
  end if;
  if corrected_rating is not null and
    (corrected_rating not between 0.5 and 5 or corrected_rating * 2 <> trunc(corrected_rating * 2)) then
    raise invalid_parameter_value using message = 'Use a valid half-star rating or null.';
  end if;

  perform pg_advisory_xact_lock(2026, 1217);
  with latest as (
    select distinct on (audience_id) * from wrapped_history.edition_payloads
    where year = 2026 and club_id = target_club_id order by audience_id, revision desc
  ), updated as (
    select latest.*, (
      select jsonb_agg(
        case when item ->> 'id' = item_id::text then
          jsonb_set(item, '{star_rating}', coalesce(to_jsonb(corrected_rating), 'null'::jsonb))
        else item end order by position
      ) from jsonb_array_elements(payload -> 'items') with ordinality as items(item, position)
    ) as replacement
    from latest
  )
  insert into wrapped_history.edition_payloads (year, club_id, audience_id, revision, payload, corrected_by, correction_reason)
  select 2026, target_club_id, audience_id, revision + 1,
    jsonb_set(payload, '{items}', replacement), session_user, btrim(reason)
  from updated where replacement is distinct from payload -> 'items' and replacement is not null;

  get diagnostics changed = row_count;
  if changed = 0 then raise no_data_found using message = 'No matching archived rating requires a correction.'; end if;
  return changed;
end;
$$;

revoke all on all functions in schema wrapped_history from public, anon, authenticated, service_role;

commit;
