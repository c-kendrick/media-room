create table public.home_feature_flags (
  id text primary key check (id in ('home_redesign', 'christmas_shelf', 'christmas_theme')),
  live boolean not null default false
);
insert into public.home_feature_flags (id) values ('home_redesign'), ('christmas_shelf'), ('christmas_theme');

create table public.home_feature_audit (
  id bigint generated always as identity primary key,
  feature_id text not null references public.home_feature_flags(id),
  live boolean not null,
  actor_id uuid not null,
  changed_at timestamptz not null default clock_timestamp()
);

alter table public.home_feature_flags enable row level security;
alter table public.home_feature_audit enable row level security;
revoke all on public.home_feature_flags, public.home_feature_audit from public, anon, authenticated;

create function public.can_manage_home_features()
returns boolean language sql stable set search_path = '' as $$
  select public.is_admin() and public.profile_is_active(auth.uid());
$$;

create function public.get_home_features()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'admin', public.can_manage_home_features(),
    'live', coalesce(jsonb_object_agg(id, live), '{}'::jsonb)
  ) from public.home_feature_flags;
$$;

create function public.set_home_feature(feature_id text, go_live boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_manage_home_features() then
    raise insufficient_privilege using message = 'An active administrator account is required.';
  end if;

  -- Serialize changes to dependent flags and record every actual transition.
  perform id from public.home_feature_flags order by id for update;
  if go_live is null or not exists (select 1 from public.home_feature_flags where id = feature_id) then
    raise invalid_parameter_value using message = 'Unknown feature or state.';
  end if;
  if feature_id = 'christmas_shelf' and go_live and not exists (
    select 1 from public.home_feature_flags where id = 'home_redesign' and live
  ) then
    raise check_violation using message = 'Publish Home before publishing the Christmas shelf.';
  end if;

  with changed as (
    update public.home_feature_flags set live = go_live
    where live <> go_live and (id = feature_id or (feature_id = 'home_redesign' and not go_live and id = 'christmas_shelf'))
    returning id, live
  )
  insert into public.home_feature_audit (feature_id, live, actor_id)
  select changed.id, changed.live, auth.uid() from changed;

  return public.get_home_features();
end;
$$;

revoke all on function public.can_manage_home_features() from public, anon, authenticated;
revoke all on function public.get_home_features() from public, anon, authenticated;
revoke all on function public.set_home_feature(text, boolean) from public, anon, authenticated;
grant execute on function public.get_home_features() to anon, authenticated;
grant execute on function public.set_home_feature(text, boolean) to authenticated;

-- Provider metadata lives separately from user catalogue records. A future editorial
-- override can set include_override on a key without being overwritten by refreshes.
create table public.seasonal_media_metadata (
  work_key text primary key,
  tmdb_id text,
  christmas_match boolean not null default false,
  include_override boolean,
  checked_at timestamptz not null default now()
);
alter table public.seasonal_media_metadata enable row level security;
revoke all on public.seasonal_media_metadata from public, anon, authenticated;
grant select, insert, update on public.seasonal_media_metadata to service_role;

create function public.seasonal_catalogue_candidates(target_club_id uuid)
returns table (item public.media_items, work_key text, tmdb_id text, watchlisted boolean)
language sql stable set search_path = '' as $$
  select m,
    case when provider.tmdb_id is not null then m.type::text || ':tmdb:' || provider.tmdb_id
      when m.year is not null then 'title:' || md5(concat_ws('|', m.type,
        lower(regexp_replace(btrim(replace(replace(m.title, '’', chr(39)), '‘', chr(39))), '\s+', ' ', 'g')), m.year))
      else 'item:' || m.id::text
    end,
    provider.tmdb_id,
    exists (
      select 1 from public.shelf_media_items sm
      join public.shelves s on s.id = sm.shelf_id and s.collection_id = m.collection_id
      join public.libraries sl on sl.id = s.library_id and sl.deleted_at is null and sl.type = 'screen'
      where sm.media_item_id = m.id and s.deleted_at is null and s.section = 'screen'
        and (s.show_in_main_watchlist or s.is_required or lower(btrim(s.name)) = 'watchlist')
    )
  from public.club_memberships cm
  join public.collections c on c.owner_id = cm.user_id
  join public.libraries l on l.collection_id = c.id and l.deleted_at is null and l.type = 'screen'
  join public.media_items m on m.library_id = l.id and m.collection_id = c.id and m.deleted_at is null
  cross join lateral (select public.media_social_provider_ids(m.type::text, m.external_ids)->>'tmdb' as tmdb_id) provider
  where cm.club_id = target_club_id and m.type in ('film', 'television')
    and public.profile_is_active(cm.user_id) and public.can_view_collection(c.id);
$$;

create function public.can_open_seasonal_club(target_club_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select public.profile_is_active(auth.uid()) and exists (
    select 1 from public.club_memberships where club_id = target_club_id and user_id = auth.uid()
  );
$$;

create function public.get_christmas_shelf(target_club_id uuid, admin_preview boolean default false, simulated_day date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  effective_day date := (now() at time zone 'Australia/Sydney')::date;
begin
  if not public.can_open_seasonal_club(target_club_id) then
    raise insufficient_privilege using message = 'An active member of this club is required.';
  end if;
  if admin_preview is true then
    if not public.can_manage_home_features() then
      raise insufficient_privilege using message = 'An active administrator account is required.';
    end if;
    effective_day := coalesce(simulated_day, effective_day);
  elsif not exists (select 1 from public.home_feature_flags where id = 'home_redesign' and live)
     or not exists (select 1 from public.home_feature_flags where id = 'christmas_shelf' and live) then
    return '[]'::jsonb;
  end if;

  if extract(month from effective_day) <> 12 or extract(day from effective_day) > 27 then return '[]'::jsonb; end if;

  return (
    with catalogue as materialized (
      select c.item, c.watchlisted,
        case when coalesce(c.tmdb_id, cached.tmdb_id) is not null
          then (c.item).type::text || ':tmdb:' || coalesce(c.tmdb_id, cached.tmdb_id)
          else c.work_key
        end as canonical_key,
        coalesce(cached.include_override, provider.include_override,
          coalesce(cached.christmas_match, false) or coalesce(provider.christmas_match, false)
          or (c.item).title ~* '\m(christmas|santa claus|noël)\M') as christmas_match,
        coalesce(c.tmdb_id, cached.tmdb_id) as tmdb_id
      from public.seasonal_catalogue_candidates(target_club_id) c
      left join public.seasonal_media_metadata cached on cached.work_key = c.work_key
      left join public.seasonal_media_metadata provider
        on provider.work_key = (c.item).type::text || ':tmdb:' || coalesce(c.tmdb_id, cached.tmdb_id)
    ), ranked as (
      select *,
        bool_or(watchlisted) over (partition by canonical_key) as any_watchlist,
        bool_or(christmas_match) over (partition by canonical_key) as any_match,
        row_number() over (partition by canonical_key
          order by (item).owned desc nulls last, watchlisted desc, ((item).poster_url is not null) desc, (item).id) as choice
      from catalogue
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', (item).id,
      'watchlisted', any_watchlist,
      'card', jsonb_build_object(
        'collection_id', (item).collection_id, 'library_id', (item).library_id, 'title', (item).title,
        'type', (item).type, 'year', (item).year, 'owned', (item).owned,
        'poster_url', (item).poster_url, 'format', (item).format,
        'platforms', (item).platforms, 'genres', (item).genres, 'star_rating', (item).star_rating,
        'external_ids', jsonb_strip_nulls(jsonb_build_object('tmdb', tmdb_id))
      )
    ) order by any_watchlist desc, lower((item).title), canonical_key), '[]'::jsonb)
    from ranked where choice = 1 and any_match
  );
end;
$$;

create function public.christmas_metadata_batch(target_club_id uuid)
returns table (work_key text, kind text, tmdb_id text, title text, year integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.can_manage_home_features() or not public.can_open_seasonal_club(target_club_id) then
    raise insufficient_privilege using message = 'An active administrator in this club is required.';
  end if;
  return query
    select distinct on (c.work_key) c.work_key, (c.item).type::text, c.tmdb_id,
      (c.item).title, (c.item).year::integer
    from public.seasonal_catalogue_candidates(target_club_id) c
    left join public.seasonal_media_metadata cached on cached.work_key = c.work_key
    where (c.tmdb_id is not null or ((c.item).year is not null and char_length((c.item).title) <= 300))
      and (cached.work_key is null or cached.checked_at < now() - interval '120 days')
    order by c.work_key, (c.item).id
    limit 16;
end;
$$;

revoke all on function public.seasonal_catalogue_candidates(uuid) from public, anon, authenticated;
revoke all on function public.can_open_seasonal_club(uuid) from public, anon, authenticated;
revoke all on function public.get_christmas_shelf(uuid, boolean, date) from public, anon, authenticated;
revoke all on function public.christmas_metadata_batch(uuid) from public, anon, authenticated;
grant execute on function public.get_christmas_shelf(uuid, boolean, date) to authenticated;
grant execute on function public.christmas_metadata_batch(uuid) to authenticated;
