insert into public.home_feature_flags (id) values ('seasonal_spotlights');

alter table public.seasonal_media_metadata
  add column shelf_metadata jsonb,
  add column shelf_checked_at timestamptz;

create table public.home_shelf_overrides (
  shelf_id text not null check (shelf_id ~ '^(seasonal|spotlight)-[a-z0-9-]+$'),
  work_key text not null check (work_key <> ''),
  included boolean not null,
  reason text not null check (btrim(reason) <> ''),
  primary key (work_key, shelf_id)
);

alter table public.home_shelf_overrides enable row level security;
revoke all on public.home_shelf_overrides from public, anon, authenticated;

-- Only return rows from the same accessible catalogue used by Christmas.
-- Matching and the Sydney calendar share a single client implementation.
create function public.get_home_shelf_catalogue(target_club_id uuid, device_preview boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.can_open_seasonal_club(target_club_id)
    or not public.feature_available('seasonal_spotlights', device_preview) then
    raise insufficient_privilege using message = 'Home shelf matches are unavailable.';
  end if;
  return (
    with catalogue as materialized (
      select c.item, c.work_key, c.watchlisted,
        coalesce(c.tmdb_id, cached.tmdb_id) as tmdb_id,
        coalesce(provider.shelf_metadata, cached.shelf_metadata, '{}'::jsonb) as metadata,
        coalesce(cached.include_override, provider.include_override,
          coalesce(cached.christmas_match, false) or coalesce(provider.christmas_match, false)
          or (c.item).title ~* '\m(christmas|santa claus|noël)\M') as christmas_match
      from public.seasonal_catalogue_candidates(target_club_id) c
      left join public.seasonal_media_metadata cached on cached.work_key = c.work_key
      left join public.seasonal_media_metadata provider
        on provider.work_key = (c.item).type::text || ':tmdb:' || coalesce(c.tmdb_id, cached.tmdb_id)
    ), keyed as (
      select *, coalesce((item).type::text || ':tmdb:' || tmdb_id, work_key) as canonical_key
      from catalogue
    ), overrides as (
      select o.work_key, jsonb_object_agg(o.shelf_id, o.included) as matches
      from public.home_shelf_overrides o
      where exists (select 1 from keyed k where o.work_key in (k.canonical_key, k.work_key))
      group by o.work_key
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', (item).id,
      'workKey', canonical_key,
      'watchlisted', watchlisted,
      'metadata', metadata,
      'christmasMatch', christmas_match,
      'overrides', coalesce(alias.matches, '{}'::jsonb) || coalesce(canonical.matches, '{}'::jsonb),
      'card', jsonb_build_object(
        'collection_id', (item).collection_id, 'library_id', (item).library_id,
        'title', (item).title, 'type', (item).type, 'year', (item).year,
        'owned', (item).owned, 'poster_url', (item).poster_url, 'format', (item).format,
        'platforms', (item).platforms, 'genres', (item).genres, 'star_rating', (item).star_rating,
        'external_ids', jsonb_strip_nulls(jsonb_build_object('tmdb', tmdb_id))
      )
    )), '[]'::jsonb)
    from keyed k
    left join overrides alias on alias.work_key = k.work_key
    left join overrides canonical on canonical.work_key = k.canonical_key
  );
end;
$$;

-- Page through a complete refresh using a stable key. Cancelled runs resume
-- from the first stale row on the next attempt with the existing cache intact.
create function public.home_shelf_metadata_batch(target_club_id uuid, after_key text, started_at timestamptz)
returns table (work_key text, kind text, tmdb_id text, title text, year integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.can_manage_home_features() or not public.can_open_seasonal_club(target_club_id) then
    raise insufficient_privilege using message = 'An active administrator in this club is required.';
  end if;
  return query
    select distinct on (c.work_key) c.work_key, (c.item).type::text,
      coalesce(c.tmdb_id, cached.tmdb_id), (c.item).title, (c.item).year::integer
    from public.seasonal_catalogue_candidates(target_club_id) c
    left join public.seasonal_media_metadata cached on cached.work_key = c.work_key
    where c.work_key > coalesce(after_key, '')
      and (coalesce(c.tmdb_id, cached.tmdb_id) is not null
        or ((c.item).year is not null and char_length((c.item).title) <= 300))
      and (cached.shelf_checked_at is null or cached.shelf_checked_at < started_at)
    order by c.work_key, (c.item).id
    limit 16;
end;
$$;

revoke all on function public.get_home_shelf_catalogue(uuid, boolean) from public, anon, authenticated;
revoke all on function public.home_shelf_metadata_batch(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.get_home_shelf_catalogue(uuid, boolean) to authenticated;
grant execute on function public.home_shelf_metadata_batch(uuid, text, timestamptz) to authenticated;
