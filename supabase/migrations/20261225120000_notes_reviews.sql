begin;

insert into public.home_feature_flags (id, live, permanently_live)
values ('notes_reviews', false, false)
on conflict (id) do nothing;

-- Keep the designation beside the entry. Wrapped's historical catalogue
-- depends on the fixed media_items row type.
create table media_catalogue.item_note_metadata (
  media_item_id uuid primary key references public.media_items(id) on delete cascade,
  contains_spoilers boolean not null default false,
  announced boolean not null default false
);
alter table media_catalogue.item_note_metadata enable row level security;
revoke all on media_catalogue.item_note_metadata from public, anon, authenticated, service_role;

create function media_catalogue.note_contains_spoilers(target_item_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select coalesce((
    select n.contains_spoilers from media_catalogue.item_note_metadata n
    where n.media_item_id = target_item_id
  ), false);
$$;

create function media_activity_private.clear_empty_note_spoiler()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update media_catalogue.item_note_metadata
  set contains_spoilers = false
  where media_item_id = new.id and contains_spoilers;
  return null;
end;
$$;

revoke all on function media_catalogue.note_contains_spoilers(uuid), media_activity_private.clear_empty_note_spoiler()
from public, anon, authenticated, service_role;
create trigger clear_empty_note_spoiler after update of notes on public.media_items
for each row when (
  old.notes is distinct from new.notes and nullif(btrim(new.notes, E' \t\r\n'), '') is null
)
execute function media_activity_private.clear_empty_note_spoiler();

-- Notes preview follows its own release schedule. Reuse the same immutable
-- activity facts and canonical work linkage as other activity types.
create or replace function public.append_media_activity(
  kind text, stamp timestamptz, item public.media_items, target_collection uuid, target_shelf uuid,
  target_library uuid, before_value jsonb default null, after_value jsonb default null,
  occurrence date default null, request uuid default null
)
returns void language plpgsql set search_path = '' as $$
declare
  inserted_id uuid;
  catalogue_active boolean := public.feature_available('canonical_titles', false);
  details jsonb;
  snap_title text;
  snap_year integer;
  snap_runtime integer;
  snap_genres text[];
  snap_creator text;
  snap_director text;
  resolved_title uuid;
begin
  if (kind <> 'note_added' and stamp < public.media_activity_starts_at())
    or not public.profile_is_active(auth.uid()) then
    return;
  end if;

  if catalogue_active and item.type is not null then
    details := media_catalogue.resolve_descriptive_details(item);
    snap_title := coalesce(details->>'title', item.title);
    snap_year := case when jsonb_typeof(details->'year') = 'number' then (details->>'year')::integer end;
    snap_runtime := case when jsonb_typeof(details->'runtime') = 'number' then (details->>'runtime')::integer end;
    snap_genres := coalesce(array(select value from jsonb_array_elements_text(details->'genres') as g(value) where value is not null), array[]::text[]);
    snap_creator := details->>'creator';
    snap_director := details->>'director';
  else
    snap_title := item.title;
    snap_year := item.year;
    snap_runtime := item.runtime;
    snap_genres := item.genres;
    snap_creator := item.creator;
    snap_director := item.director;
  end if;

  insert into public.media_activity_events (
    actor_id, collection_id, media_item_id, shelf_id, library_id, activity_type, media_type,
    work_key, work_snapshot, previous_value, new_value, occurred_on, recorded_at, request_id
  ) values (
    auth.uid(), coalesce(target_collection, item.collection_id), item.id, target_shelf,
    coalesce(target_library, item.library_id), kind, item.type::text,
    case when item.type is not null then public.media_reaction_work_key(item.type::text, snap_title, snap_year) end,
    case when item.type is not null then jsonb_strip_nulls(jsonb_build_object(
      'title', snap_title, 'year', snap_year, 'runtime', snap_runtime, 'genres', snap_genres,
      'creator', snap_creator, 'director', snap_director,
      'providers', public.media_social_provider_ids(item.type::text, item.external_ids)
    )) end,
    before_value, after_value,
    case when request is not null then occurrence else (stamp at time zone 'Australia/Sydney')::date end,
    stamp, request
  )
  on conflict (actor_id, request_id) do nothing
  returning id into inserted_id;

  if inserted_id is not null and item.id is not null then
    resolved_title := media_catalogue.resolve_item_title_id(item);
    if resolved_title is not null then
      insert into media_catalogue.activity_event_titles (event_id, title_id)
      values (inserted_id, resolved_title)
      on conflict (event_id) do nothing;
    end if;
  end if;
end;
$$;

create function public.save_media_item_with_note(
  target_media_item_id uuid,
  changes jsonb,
  reset_fields text[] default array[]::text[],
  reset_all_overrides boolean default false,
  catalogue_preview boolean default false,
  notes_preview boolean default false
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  previous public.media_items%rowtype;
  updated public.media_items%rowtype;
  saved jsonb;
  stamp timestamptz := statement_timestamp();
begin
  if not public.profile_is_active(actor) or not public.feature_available('notes_reviews', notes_preview) then
    raise insufficient_privilege using message = 'Notes & Reviews is unavailable.';
  end if;
  if jsonb_typeof(changes) is distinct from 'object'
    or not (changes ?| array['notes', 'notes_spoiler'])
    or (changes ? 'notes' and jsonb_typeof(changes->'notes') not in ('string', 'null'))
    or (changes ? 'notes_spoiler' and jsonb_typeof(changes->'notes_spoiler') <> 'boolean') then
    raise invalid_parameter_value using message = 'A valid note change is required.';
  end if;

  -- Use the existing editor's lock order for canonical entries.
  if public.feature_available('canonical_titles', catalogue_preview) then
    perform 1 from media_catalogue.item_map im
    join media_catalogue.user_media_titles uv using (user_id, title_id)
    where im.item_id = target_media_item_id and im.user_id = actor
    for update of uv;
  end if;
  select m.* into previous
  from public.media_items m
  join public.collections c on c.id = m.collection_id
  join public.libraries l on l.id = m.library_id and l.collection_id = m.collection_id
  where m.id = target_media_item_id and m.deleted_at is null and l.deleted_at is null
    and m.type in ('film', 'television', 'book', 'game')
    and (c.owner_id = actor or (
      m.contributor_id = actor
      and public.shelf_collaboration_is_active(m.contributed_to_shelf_id, actor)
      and public.collaborative_media_membership_is_valid(m.id, m.contributed_to_shelf_id, actor)
    ))
  for update of m;
  if not found then raise insufficient_privilege using message = 'This note cannot be edited.'; end if;

  saved := public.save_media_item_details(target_media_item_id, changes - 'notes_spoiler',
    reset_fields, reset_all_overrides, catalogue_preview);

  select * into updated from public.media_items where id = previous.id;
  if changes ? 'notes_spoiler' and nullif(btrim(updated.notes, E' \t\r\n'), '') is not null then
    insert into media_catalogue.item_note_metadata as n (media_item_id, contains_spoilers)
    values (updated.id, (changes->>'notes_spoiler')::boolean)
    on conflict (media_item_id) do update set contains_spoilers = excluded.contains_spoilers
    where n.contains_spoilers is distinct from excluded.contains_spoilers;
  end if;

  -- One announcement per entry, including after deletion or rewriting.
  if nullif(btrim(previous.notes, E' \t\r\n'), '') is null
    and nullif(btrim(updated.notes, E' \t\r\n'), '') is not null then
    insert into media_catalogue.item_note_metadata as n (media_item_id, announced)
    values (updated.id, true)
    on conflict (media_item_id) do update set announced = true where not n.announced;
    if found then
      perform public.append_media_activity('note_added', stamp, updated, null, updated.contributed_to_shelf_id, null);
    end if;
  end if;
  return jsonb_set(saved, '{item,notes_spoiler}', to_jsonb(media_catalogue.note_contains_spoilers(updated.id)));
end;
$$;

revoke all on function public.save_media_item_with_note(uuid,jsonb,text[],boolean,boolean,boolean) from public, anon;
grant execute on function public.save_media_item_with_note(uuid,jsonb,text[],boolean,boolean,boolean) to authenticated;


-- Carry the designation with notes through effective, detail and shared reads.

create or replace function media_catalogue.effective_media_json(
  item public.media_items,
  apply_effective boolean,
  include_owner_meta boolean default false,
  sanitized boolean default false,
  apply_identity boolean default false
)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  details jsonb;
  base jsonb;
  verified_title_id uuid;
  resolved_rating numeric;
begin
  details := case when apply_effective
    then media_catalogue.resolve_descriptive_details(item)
    else media_catalogue.item_descriptive_json(item)
  end;
  resolved_rating := media_catalogue.resolve_effective_star_rating(item, apply_identity);

  base := jsonb_build_object(
    'id', item.id,
    'legacy_id', item.legacy_id,
    'collection_id', item.collection_id,
    'library_id', item.library_id,
    'type', item.type,
    'title', details->>'title',
    'year', case when jsonb_typeof(details->'year') = 'number' then (details->>'year')::smallint end,
    'status', item.status,
    'priority', item.priority,
    'notes', item.notes,
    'notes_spoiler', item.notes is not null and media_catalogue.note_contains_spoilers(item.id),
    'poster_url', details->>'poster_url',
    'creator', details->>'creator',
    'director', details->>'director',
    'description', details->>'description',
    'format', item.format,
    'platforms', to_jsonb(coalesce(item.platforms, array[]::text[])),
    'genres', details->'genres',
    'rating', item.rating,
    'star_rating', resolved_rating,
    'owned', item.owned,
    'runtime', case when jsonb_typeof(details->'runtime') = 'number' then
      case when (details->'runtime') between '1'::jsonb and '2147483647'::jsonb
        then (details->>'runtime')::integer else item.runtime end
      end,
    'external_ids', item.external_ids,
    'logged_on', item.logged_on,
    'deleted_at', item.deleted_at,
    'created_at', item.created_at,
    'updated_at', item.updated_at
  );

  if not sanitized then
    base := base || jsonb_build_object(
      'contributor_id', item.contributor_id,
      'contributed_to_shelf_id', item.contributed_to_shelf_id
    );
  end if;

  -- Never emit canonical_title_id on sanitized shares or for provisional items.
  if not sanitized and ((apply_effective and include_owner_meta) or (apply_identity and auth.uid() is not null)) then
    verified_title_id := media_catalogue.resolve_item_title_id(item);
    if verified_title_id is not null and media_catalogue.is_verified_title(verified_title_id) then
      base := base || jsonb_build_object('canonical_title_id', verified_title_id);
    end if;
  end if;

  return base;
end;
$$;

create or replace function public.load_effective_media_details(
  target_media_item_id uuid,
  catalogue_preview boolean default false,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  apply_effective boolean := public.feature_available('canonical_titles', catalogue_preview or identity_preview);
  apply_identity boolean := public.feature_available('canonical_identity', identity_preview);
  item public.media_items%rowtype;
  owner_id uuid;
  projected jsonb;
begin
  select m.* into item
  from public.media_items m
  where m.id = target_media_item_id
    and (
      public.can_manage_collection(m.collection_id)
      or (
        m.deleted_at is null
        and public.can_view_collection(m.collection_id)
        and exists (select 1 from public.libraries l where l.id = m.library_id and l.deleted_at is null)
      )
    );
  if not found then
    return null;
  end if;

  select c.owner_id into owner_id from public.collections c where c.id = item.collection_id;
  projected := media_catalogue.effective_media_json(item, apply_effective, owner_id = auth.uid(), false, apply_identity);

  return jsonb_build_object(
    'id', projected->'id',
    'title', projected->'title',
    'year', projected->'year',
    'notes', projected->'notes',
    'notes_spoiler', projected->'notes_spoiler',
    'creator', projected->'creator',
    'director', projected->'director',
    'description', projected->'description',
    'poster_url', projected->'poster_url',
    'genres', projected->'genres',
    'runtime', projected->'runtime',
    'external_ids', projected->'external_ids',
    'star_rating', projected->'star_rating',
    'details_loaded', true
  ) || case when projected ? 'canonical_title_id'
    then jsonb_build_object('canonical_title_id', projected->'canonical_title_id')
    else '{}'::jsonb end;
end;
$$;

create or replace function public.load_effective_section_details(
  target_collection_id uuid,
  target_section public.media_section default null,
  target_library_id uuid default null,
  catalogue_preview boolean default false,
  identity_preview boolean default false
)
returns jsonb language sql stable security definer set search_path = '' as $$
  with flags as materialized (
    select
      public.feature_available('canonical_titles', catalogue_preview or identity_preview) as catalogue_active,
      public.feature_available('canonical_identity', identity_preview) as identity_active
  ), visible_collection as materialized (
    select c.id, c.owner_id, public.can_manage_collection(c.id) as can_manage
    from public.collections c
    where c.id = target_collection_id and public.can_view_collection(c.id)
  ), projected as materialized (
    select m.id, m.created_at, media_catalogue.effective_media_json(
      m, flags.catalogue_active, c.owner_id = auth.uid(), false, flags.identity_active
    ) as data
    from public.media_items m
    join visible_collection c on c.id = m.collection_id
    cross join flags
    where (
      c.can_manage
      or (m.deleted_at is null and exists (select 1 from public.libraries l where l.id = m.library_id and l.deleted_at is null))
    )
    and (
      (target_library_id is not null and m.library_id = target_library_id)
      or (target_library_id is null and (
        (target_section = 'screen' and m.type in ('film', 'television'))
        or (target_section = 'book' and m.type = 'book')
        or (target_section = 'game' and m.type = 'game')
      ))
    )
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', p.data->'id', 'title', p.data->'title', 'year', p.data->'year',
      'notes', p.data->'notes', 'notes_spoiler', p.data->'notes_spoiler', 'creator', p.data->'creator', 'director', p.data->'director',
      'description', p.data->'description', 'poster_url', p.data->'poster_url',
      'genres', p.data->'genres', 'runtime', p.data->'runtime',
      'external_ids', p.data->'external_ids', 'star_rating', p.data->'star_rating',
      'details_loaded', true
    ) || case when p.data ? 'canonical_title_id'
      then jsonb_build_object('canonical_title_id', p.data->'canonical_title_id')
      else '{}'::jsonb end
    order by p.created_at, p.id
  ), '[]'::jsonb)
  from projected p;
$$;

-- Keep each selected Social note and its designation on the same source row.

create or replace function public.load_media_social(
  target_media_item_id uuid,
  identity_preview boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  target public.media_items%rowtype;
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
  target_title_id uuid;
  target_is_verified boolean := false;
begin
  if actor is null or not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  select * into target from public.media_items where id = target_media_item_id;
  if not found or not public.media_social_item_is_visible(target) then
    raise insufficient_privilege using message = 'Visible media item required.';
  end if;

  if not identity_active then
    return (
      with people as materialized (
        select p.id, p.display_name, p.username,
          public.are_friends(p.id) as friend,
          public.shares_club_with(p.id) as shared_club
        from public.profiles p
        where public.can_view_media_reaction(p.id)
      ),
      copies as materialized (
        select c.owner_id, m.id, m.star_rating, nullif(btrim(m.notes, E' \t\r\n'), '') as notes,
          public.media_social_match_rank(target, m) as match_rank,
          m.updated_at
        from public.media_items m
        join public.collections c on c.id = m.collection_id
        join people p on p.id = c.owner_id
        where public.media_social_item_is_visible(m)
          and m.type = target.type
          and (m.type not in ('film', 'television', 'game') or m.year = target.year
            or (m.external_ids <> '{}'::jsonb and target.external_ids <> '{}'::jsonb))
          and public.media_social_match_rank(target, m) > 0
      ),
      ratings as (
        select distinct on (owner_id) owner_id, star_rating
        from copies where star_rating is not null
        order by owner_id, match_rank desc, updated_at desc, id
      ),
      notes as (
        select distinct on (owner_id) owner_id, id, notes
        from copies where notes is not null
        order by owner_id, match_rank desc, updated_at desc, id
      ),
      reactions as (
        select r.user_id,
          bool_or(r.kind = 'like') as loved,
          bool_or(r.kind = 'priority') as priority
        from public.media_reactions r
        join people p on p.id = r.user_id
        left join public.media_social_reaction_sources s
          on s.user_id = r.user_id and s.kind = r.kind and s.work_key = r.work_key
        left join public.media_items src on src.id = s.media_item_id
        where r.state = 'active' and r.media_type = target.type::text
          and (
            (s.user_id is not null and src.id is not null
              and public.media_social_item_is_visible(src)
              and public.media_social_match_rank(target, src) > 0)
            or (s.user_id is null and (
              exists (
                select 1 from copies c
                where c.owner_id = r.user_id
                  and exists (
                    select 1 from public.media_items m
                    where m.id = c.id
                      and public.media_reaction_work_key(m.type::text, m.title, m.year) = r.work_key
                  )
              )
              or (
                target.year is not null
                and r.work_key = public.media_reaction_work_key(target.type::text, target.title, target.year)
                and not exists (
                  select 1 from public.media_items m
                  join public.collections c on c.id = m.collection_id
                  where c.owner_id = r.user_id and public.media_social_item_is_visible(m)
                    and public.media_reaction_work_key(m.type::text, m.title, m.year) = r.work_key
                    and public.media_social_match_rank(target, m) = 0
                )
              )
            ))
          )
        group by r.user_id
      ),
      activity as (
        select p.id, p.display_name, p.username, p.friend, p.shared_club,
          rt.star_rating as rating, nt.notes, media_catalogue.note_contains_spoilers(nt.id) as notes_spoiler,
          coalesce(rx.loved, false) as loved,
          coalesce(rx.priority, false) as priority
        from people p
        left join ratings rt on rt.owner_id = p.id
        left join notes nt on nt.owner_id = p.id
        left join reactions rx on rx.user_id = p.id
        where rt.star_rating is not null or nt.notes is not null or rx.loved or rx.priority
      )
      select jsonb_build_object(
        'average_rating', (select round(avg(rating)::numeric, 2) from activity where rating is not null),
        'rating_count', (select count(*) from activity where rating is not null),
        'love_count', (select count(*) from activity where loved),
        'priority_count', (select count(*) from activity where priority),
        'activity', coalesce((
          select jsonb_agg(to_jsonb(a) order by a.notes is null, lower(a.display_name), a.id)
          from activity a
        ), '[]'::jsonb)
      )
    );
  end if;

  target_title_id := media_catalogue.resolve_item_title_id(target);
  target_is_verified := target_title_id is not null and media_catalogue.is_verified_title(target_title_id);

  return (
    with people as materialized (
      select p.id, p.display_name, p.username,
        public.are_friends(p.id) as friend,
        public.shares_club_with(p.id) as shared_club
      from public.profiles p
      where public.can_view_media_reaction(p.id)
    ),
    copies as materialized (
      select c.owner_id, m.id,
        media_catalogue.resolve_effective_star_rating(m, true) as star_rating,
        nullif(btrim(m.notes, E' \t\r\n'), '') as notes,
        case
          when m.id = target.id then 3
          when target_is_verified and (im.title_id is not null and media_catalogue.is_verified_title(im.title_id))
            then case when im.title_id = target_title_id then 3 else 0 end
          else public.media_social_match_rank(target, m)
        end as match_rank,
        m.updated_at
      from public.media_items m
      join public.collections c on c.id = m.collection_id
      join people p on p.id = c.owner_id
      left join media_catalogue.item_map im on im.item_id = m.id
      where m.type = target.type and public.media_social_item_is_visible(m)
        and (
          (target_is_verified and im.title_id = target_title_id)
          or m.id = target.id
          or (
            (not target_is_verified or im.title_id is null or not media_catalogue.is_verified_title(im.title_id))
            and (m.type not in ('film', 'television', 'game') or m.year = target.year
              or (m.external_ids <> '{}'::jsonb and target.external_ids <> '{}'::jsonb))
            and public.media_social_match_rank(target, m) > 0
            and not (
              target_is_verified and exists (
                select 1
                from jsonb_each_text(public.media_social_provider_ids(m.type::text, m.external_ids)) pid
                join media_catalogue.title_identities ti
                  on ti.title_id = target_title_id
                 and ti.provider = pid.key
                where ti.work_id <> pid.value
              )
            )
            and not (
              not target_is_verified and im.title_id is not null and media_catalogue.is_verified_title(im.title_id)
              and exists (
                select 1
                from jsonb_each_text(public.media_social_provider_ids(target.type::text, target.external_ids)) pid
                join media_catalogue.title_identities ti
                  on ti.title_id = im.title_id
                 and ti.provider = pid.key
                where ti.work_id <> pid.value
              )
            )
          )
        )
    ),
    ratings as (
      select distinct on (owner_id) owner_id, star_rating
      from copies where star_rating is not null and match_rank > 0
      order by owner_id, match_rank desc, updated_at desc, id
    ),
    notes as (
      select distinct on (owner_id) owner_id, id, notes
      from copies where notes is not null and match_rank > 0
      order by owner_id, match_rank desc, updated_at desc, id
    ),
    canonical_rx as (
      select r.user_id, r.kind
      from media_catalogue.visible_verified_reactions(
        case when target_is_verified then array[target_title_id] else array[]::uuid[] end,
        (select array_agg(p.id) from people p)
      ) r
      where r.state = 'active'
      union
      select tr.user_id, tr.kind
      from media_catalogue.title_reactions tr
      join people p on p.id = tr.user_id
      left join public.media_items src on src.id = tr.source_media_item_id
      where not target_is_verified and tr.state = 'active'
        and (
          (target_title_id is not null and tr.title_id = target_title_id)
          or (src.id is not null and not media_catalogue.is_verified_title(tr.title_id)
            and public.media_social_match_rank(target, src) > 0)
          or exists (
            select 1 from copies c
            join media_catalogue.item_map cim on cim.item_id = c.id
            where c.match_rank > 0 and cim.title_id = tr.title_id
          )
        )
        and (
          (tr.source_media_item_id is null and exists (select 1 from copies c where c.owner_id = tr.user_id and c.match_rank > 0))
          or (src.id is not null and public.media_social_item_is_visible(src)
            and media_catalogue.reaction_source_is_available(src, tr.user_id))
        )
    ),
    legacy_rx as (
      select r.user_id, r.kind
      from public.media_reactions r
      join people p on p.id = r.user_id
      left join public.media_social_reaction_sources s
        on s.user_id = r.user_id and s.kind = r.kind and s.work_key = r.work_key
      left join public.media_items src on src.id = s.media_item_id
      left join media_catalogue.item_map sim on sim.item_id = s.media_item_id
      where not target_is_verified and r.state = 'active' and r.media_type = target.type::text
        and not exists (
          select 1 from media_catalogue.title_reactions tr
          where tr.user_id = r.user_id and tr.kind = r.kind
            and (
              tr.legacy_work_key = r.work_key
              or (sim.title_id is not null and tr.title_id = sim.title_id)
            )
        )
        and (
          (s.user_id is not null and src.id is not null and public.media_social_item_is_visible(src)
            and media_catalogue.reaction_source_is_available(src, r.user_id) and (
            (target_title_id is not null and sim.title_id = target_title_id)
            or (
              (not target_is_verified or sim.title_id is null or not media_catalogue.is_verified_title(sim.title_id))
              and public.media_social_match_rank(target, src) > 0
              and not (
                target_is_verified and exists (
                  select 1
                  from jsonb_each_text(public.media_social_provider_ids(src.type::text, src.external_ids)) pid
                  join media_catalogue.title_identities ti
                    on ti.title_id = target_title_id
                   and ti.provider = pid.key
                  where ti.work_id <> pid.value
                )
              )
              and not (
                not target_is_verified and sim.title_id is not null and media_catalogue.is_verified_title(sim.title_id)
                and exists (
                  select 1
                  from jsonb_each_text(public.media_social_provider_ids(target.type::text, target.external_ids)) pid
                  join media_catalogue.title_identities ti
                    on ti.title_id = sim.title_id
                   and ti.provider = pid.key
                  where ti.work_id <> pid.value
                )
              )
            )
          ))
          or (s.user_id is null and (
            exists (
              select 1 from copies c
              where c.owner_id = r.user_id and c.match_rank > 0
                and exists (
                  select 1 from public.media_items m
                  where m.id = c.id
                    and public.media_reaction_work_key(m.type::text, m.title, m.year::integer) = r.work_key
                )
            )
            or (
              target.year is not null and not target_is_verified
              and r.work_key = public.media_reaction_work_key(target.type::text, target.title, target.year::integer)
              and not exists (
                select 1 from public.media_items m
                join public.collections c on c.id = m.collection_id
                where c.owner_id = r.user_id and public.media_social_item_is_visible(m)
                  and public.media_reaction_work_key(m.type::text, m.title, m.year::integer) = r.work_key
                  and public.media_social_match_rank(target, m) = 0
              )
            )
          ))
        )
    ),
    reactions as (
      select user_id,
        bool_or(kind = 'like') as loved,
        bool_or(kind = 'priority') as priority
      from (select user_id, kind from canonical_rx union select user_id, kind from legacy_rx) combined
      group by user_id
    ),
    activity as (
      select p.id, p.display_name, p.username, p.friend, p.shared_club,
        rt.star_rating as rating, nt.notes, media_catalogue.note_contains_spoilers(nt.id) as notes_spoiler,
        coalesce(rx.loved, false) as loved,
        coalesce(rx.priority, false) as priority
      from people p
      left join ratings rt on rt.owner_id = p.id
      left join notes nt on nt.owner_id = p.id
      left join reactions rx on rx.user_id = p.id
      where rt.star_rating is not null or nt.notes is not null or rx.loved or rx.priority
    )
    select jsonb_build_object(
      'average_rating', (select round(avg(rating)::numeric, 2) from activity where rating is not null),
      'rating_count', (select count(*) from activity where rating is not null),
      'love_count', (select count(*) from activity where loved),
      'priority_count', (select count(*) from activity where priority),
      'activity', coalesce((
        select jsonb_agg(to_jsonb(a) order by a.notes is null, lower(a.display_name), a.id)
        from activity a
      ), '[]'::jsonb)
    )
  );
end;
$$;

-- Existing Club Activity stays available on its own release schedule. Note
-- announcements contain a link to the item, with no note text in feed cards.
drop function public.get_club_activity(uuid,boolean,date,timestamptz,uuid,boolean);

create function public.get_club_activity(
  target_club_id uuid,
  device_preview boolean default false,
  before_day date default null,
  before_recorded_at timestamptz default null,
  before_id uuid default null,
  identity_preview boolean default false,
  notes_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  catalogue_active boolean := public.feature_available('canonical_titles', identity_preview);
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
  notes_active boolean := public.feature_available('notes_reviews', notes_preview);
begin
  if public.club_home_feature_allowed(target_club_id, 'club_activity', device_preview) is not true then
    raise insufficient_privilege using message = 'Club Activity is unavailable.';
  end if;

  return coalesce((
    with latest as materialized (
      select e.id, e.actor_id, p.display_name as member_name, e.activity_type, e.occurred_on, e.recorded_at, (e.request_id is not null) as can_clear_date,
        coalesce(e.occurred_on, (e.recorded_at at time zone 'Australia/Sydney')::date) as sort_day,
        media_catalogue.club_home_card_json(m, catalogue_active, identity_active) as media
      from public.media_activity_events e
      join public.club_memberships actor on actor.club_id = target_club_id and actor.user_id = e.actor_id
      join public.profiles p on p.id = e.actor_id
      join public.media_items m on m.id = e.media_item_id and m.deleted_at is null
      join public.libraries l on l.id = m.library_id and l.collection_id = m.collection_id and l.deleted_at is null
      join public.collections c on c.id = m.collection_id
      join public.club_memberships owner on owner.club_id = target_club_id and owner.user_id = c.owner_id
      where e.activity_type in ('media_added', 'watched', 'rewatched', 'reading_started', 'reading_finished', 'reread', 'playing_started', 'played', 'completed', 'replayed', 'note_added')
        and (e.activity_type <> 'note_added' or notes_active)
        and m.type in ('film', 'television', 'book', 'game')
        and public.profile_is_active(e.actor_id)
        and public.can_view_collection(c.id)
      order by sort_day desc, e.recorded_at desc, e.id desc
      limit 64
    )
    select jsonb_agg(jsonb_build_object(
      'id', l.id, 'actor_id', l.actor_id, 'member_name', l.member_name,
      'activity_type', l.activity_type, 'occurred_on', l.occurred_on,
      'recorded_at', l.recorded_at, 'can_clear_date', l.can_clear_date, 'media', l.media
    ) order by l.sort_day desc, l.recorded_at desc, l.id desc)
    from latest l
    where before_recorded_at is null
      or (l.sort_day, l.recorded_at, l.id) < (
        coalesce(before_day, (before_recorded_at at time zone 'Australia/Sydney')::date),
        before_recorded_at,
        before_id
      )
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.get_club_activity(uuid,boolean,date,timestamptz,uuid,boolean,boolean) from public, anon;
grant execute on function public.get_club_activity(uuid,boolean,date,timestamptz,uuid,boolean,boolean) to authenticated;


-- A same-owner shelf copy carries note protection with its private fields.

create or replace function public.clone_media_to_library(
  source_media_id uuid,
  destination_library uuid,
  include_private boolean,
  preserve_deleted boolean default false
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  copied_id uuid;
  destination_collection uuid;
  source public.media_items;
  source_details jsonb;
  catalogue_active boolean := public.feature_available('canonical_titles', false);
  source_title_id uuid;
  verified_title_id uuid;
begin
  select * into source from public.media_items where id = source_media_id;
  if not found then raise exception 'Source item is unavailable'; end if;
  select collection_id into destination_collection from public.libraries where id = destination_library;

  source_details := case when catalogue_active
    then media_catalogue.resolve_descriptive_details(source)
    else media_catalogue.item_descriptive_json(source)
  end;

  insert into public.media_items(
    collection_id, library_id, type, title, year, status, priority, notes, poster_url, creator, director,
    description, format, platforms, genres, rating, star_rating, owned, runtime, external_ids, logged_on, deleted_at
  ) values (
    destination_collection,
    destination_library,
    source.type,
    source_details->>'title',
    case when jsonb_typeof(source_details->'year') = 'number' then (source_details->>'year')::smallint end,
    case when include_private then source.status else null end,
    case when include_private then source.priority else null end,
    case when include_private then source.notes else null end,
    source_details->>'poster_url',
    source_details->>'creator',
    source_details->>'director',
    source_details->>'description',
    case when include_private then source.format else null end,
    case when include_private then source.platforms else '{}'::text[] end,
    coalesce(array(select value from jsonb_array_elements_text(source_details->'genres') where value is not null), '{}'::text[]),
    case when include_private then source.rating else null end,
    case when include_private then source.star_rating else null end,
    case when include_private then source.owned else false end,
    case when jsonb_typeof(source_details->'runtime') = 'number' then (source_details->>'runtime')::integer end,
    source.external_ids,
    case when include_private then source.logged_on else null end,
    case when preserve_deleted then source.deleted_at else null end
  ) returning id into copied_id;

  if include_private and media_catalogue.note_contains_spoilers(source.id) then
    insert into media_catalogue.item_note_metadata (media_item_id, contains_spoilers)
    values (copied_id, true);
  end if;

  if catalogue_active then
    select im.title_id into source_title_id from media_catalogue.item_map im where im.item_id = source.id;
    if include_private and source_title_id is not null then
      -- Same owner copy/move: preserve link to the owner's title & version.
      insert into media_catalogue.item_map (
        item_id, user_id, title_id, legacy_evidence, legacy_details, legacy_star_rating, entry_overrides
      )
      select copied_id, im.user_id, im.title_id, im.legacy_evidence, source_details, source.star_rating, '{}'::jsonb
      from media_catalogue.item_map im where im.item_id = source.id;
      perform media_catalogue.mirror_effective_to_media_items(
        (select owner_id from public.collections where id = destination_collection),
        source_title_id,
        copied_id
      );
    else
      -- Cross-user copy: share verified canonical work only, never overwrite recipient's version.
      if source_title_id is not null then
        select id into verified_title_id from media_catalogue.media_titles
        where id = source_title_id and provisional_item_id is null;
      end if;
      perform media_catalogue.ensure_item_mapped(
        (select m from public.media_items m where m.id = copied_id),
        verified_title_id,
        false,
        'keep_existing',
        auth.uid(),
        'import_create'
      );
    end if;
  end if;

  perform public.append_media_activity(
    case when preserve_deleted then 'media_library_moved' else 'media_copied' end,
    statement_timestamp(), (select m from public.media_items m where m.id = copied_id),
    null, null, destination_library,
    case when include_private then jsonb_build_object('media_item_id', source.id, 'library_id', source.library_id) end,
    jsonb_build_object('media_item_id', copied_id, 'library_id', destination_library)
  );
  return copied_id;
end;
$$;

-- Let the established authorized backup import restore each row first. Older
-- backups omit the designation and leave existing protection in place.
alter function public.import_collection_backup(uuid,jsonb,boolean) set schema media_catalogue;
alter function media_catalogue.import_collection_backup(uuid,jsonb,boolean) security invoker;
revoke all on function media_catalogue.import_collection_backup(uuid,jsonb,boolean) from public, anon, authenticated, service_role;
create function public.import_collection_backup(
  target_collection_id uuid,
  backup jsonb,
  identity_preview boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
begin
  result := media_catalogue.import_collection_backup(target_collection_id, backup, identity_preview);
  with entries as (
    select distinct on (item_key) item_key, entry
    from jsonb_array_elements(backup->'media') with ordinality as restored(entry, position)
    cross join lateral (select trim(coalesce(entry->>'item_id', entry->>'database_id')) as item_key) key
    order by item_key, position desc
  )
  insert into media_catalogue.item_note_metadata as n (media_item_id, contains_spoilers)
  select m.id, (e.entry->>'notes_spoiler')::boolean
  from entries e
  join public.media_items m on m.collection_id = target_collection_id and m.legacy_id = e.item_key
  where jsonb_typeof(e.entry->'notes_spoiler') = 'boolean'
    and nullif(btrim(m.notes, E' \t\r\n'), '') is not null
  on conflict (media_item_id) do update set contains_spoilers = excluded.contains_spoilers
  where n.contains_spoilers is distinct from excluded.contains_spoilers;
  return result;
end;
$$;

revoke all on function public.import_collection_backup(uuid,jsonb,boolean) from public, anon;
grant execute on function public.import_collection_backup(uuid,jsonb,boolean) to authenticated;

notify pgrst, 'reload schema';
commit;
