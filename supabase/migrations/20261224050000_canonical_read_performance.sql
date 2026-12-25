begin;

create or replace function public.seasonal_catalogue_candidates(target_club_id uuid)
returns table (item public.media_items, work_key text, tmdb_id text, watchlisted boolean)
language sql stable set search_path = '' as $$
  with visible_collections as materialized (
    select c.id
    from public.club_memberships cm
    join public.collections c on c.owner_id = cm.user_id
    where cm.club_id = target_club_id and public.profile_is_active(cm.user_id)
      and public.can_view_collection(c.id)
  ), watchlist_items as materialized (
    select distinct s.collection_id, sm.media_item_id
    from visible_collections c
    join public.shelves s on s.collection_id = c.id
    join public.libraries sl on sl.id = s.library_id and sl.deleted_at is null and sl.type = 'screen'
    join public.shelf_media_items sm on sm.shelf_id = s.id
    where s.deleted_at is null and s.section = 'screen'
      and (s.show_in_main_watchlist or s.is_required or lower(btrim(s.name)) = 'watchlist')
  )
  select m,
    case when provider.tmdb_id is not null then m.type::text || ':tmdb:' || provider.tmdb_id
      when m.year is not null then 'title:' || md5(concat_ws('|', m.type,
        lower(regexp_replace(btrim(replace(replace(m.title, '’', chr(39)), '‘', chr(39))), '\s+', ' ', 'g')), m.year))
      else 'item:' || m.id::text
    end,
    provider.tmdb_id,
    wl.media_item_id is not null
  from visible_collections c
  join public.libraries l on l.collection_id = c.id and l.deleted_at is null and l.type = 'screen'
  join public.media_items m on m.library_id = l.id and m.collection_id = c.id and m.deleted_at is null
  left join watchlist_items wl on wl.collection_id = m.collection_id and wl.media_item_id = m.id
  cross join lateral (select public.media_social_provider_ids(m.type::text, m.external_ids)->>'tmdb' as tmdb_id) provider
  where m.type in ('film', 'television');
$$;

create or replace function public.get_christmas_shelf(
  target_club_id uuid,
  admin_preview boolean default false,
  simulated_day date default null,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  day_value date;
  catalogue_active boolean := public.feature_available('canonical_titles', identity_preview);
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
begin
  if not public.can_open_seasonal_club(target_club_id) then
    raise insufficient_privilege using message = 'Club access is required.';
  end if;
  if admin_preview then
    if not public.can_manage_home_features() then
      raise insufficient_privilege using message = 'An active administrator is required to preview.';
    end if;
    day_value := coalesce(simulated_day, (now() at time zone 'Australia/Sydney')::date);
  else
    if not public.feature_available('home_redesign', false) or not public.feature_available('christmas_shelf', false) then
      return '[]'::jsonb;
    end if;
    day_value := (now() at time zone 'Australia/Sydney')::date;
  end if;

  if extract(month from day_value) <> 12 or extract(day from day_value) > 27 then
    return '[]'::jsonb;
  end if;

  return coalesce((
    with candidates as materialized (
      select c.*,
        case when identity_active then media_catalogue.resolve_item_title_id(c.item) end as title_id,
        case when catalogue_active then media_catalogue.resolve_descriptive_details(c.item)
          else media_catalogue.item_descriptive_json(c.item) end as eff_details
      from public.seasonal_catalogue_candidates(target_club_id) c
    ), catalogue as materialized (
      select c.item, c.work_key, c.watchlisted, c.title_id,
        mt.id is not null as verified,
        case when identity_active then media_catalogue.verified_tmdb_id(
          c.title_id, (c.item).type, (c.item).external_ids
        ) else c.tmdb_id end as raw_tmdb_id,
        cached.tmdb_id as cached_tmdb_id,
        cached.christmas_match as cached_match,
        cached.include_override as cached_override,
        provider.christmas_match as provider_match,
        provider.include_override as provider_override,
        stm.christmas_match as title_match,
        stm.include_override as title_override,
        stm.tmdb_id as title_tmdb_id,
        c.eff_details,
        media_catalogue.resolve_effective_star_rating(c.item, identity_active) as eff_rating
      from candidates c
      left join media_catalogue.media_titles mt on mt.id = c.title_id and mt.provisional_item_id is null
      left join public.seasonal_media_metadata cached on cached.work_key = c.work_key
      left join public.seasonal_media_metadata provider
        on provider.work_key = (c.item).type::text || ':tmdb:' || coalesce(c.tmdb_id, cached.tmdb_id)
      left join media_catalogue.seasonal_title_metadata stm
        on stm.title_id = c.title_id
    ), resolved as (
      select *,
        coalesce(title_tmdb_id, raw_tmdb_id, cached_tmdb_id) as tmdb_id,
        case
          when verified
            then 'canonical:' || title_id::text
          else coalesce((item).type::text || ':tmdb:' || coalesce(raw_tmdb_id, cached_tmdb_id), work_key)
        end as canonical_key,
        coalesce(
          title_override, cached_override, provider_override,
          coalesce(title_match, false) or coalesce(cached_match, false) or coalesce(provider_match, false)
            or coalesce(eff_details->>'title', (item).title) ~* '\m(christmas|santa claus|noël)\M'
        ) as christmas_match
      from catalogue
    ), ranked as (
      select *,
        bool_or(watchlisted) over (partition by canonical_key) as any_watchlist,
        bool_or(christmas_match) over (partition by canonical_key) as any_match,
        row_number() over (
          partition by canonical_key
          order by (item).owned desc nulls last, watchlisted desc,
            (eff_details->>'poster_url' is not null) desc, (item).id
        ) as pick
      from resolved
    )
    select jsonb_agg(jsonb_build_object(
      'id', (item).id,
      'watchlisted', any_watchlist,
      'card', jsonb_build_object(
        'collection_id', (item).collection_id,
        'library_id', (item).library_id,
        'title', coalesce(eff_details->>'title', (item).title),
        'type', (item).type,
        'year', case when jsonb_typeof(eff_details->'year') = 'number' then (eff_details->>'year')::smallint end,
        'owned', (item).owned,
        'poster_url', eff_details->>'poster_url',
        'format', (item).format,
        'platforms', (item).platforms,
        'genres', coalesce(eff_details->'genres', '[]'::jsonb),
        'star_rating', eff_rating,
        'external_ids', jsonb_strip_nulls(jsonb_build_object('tmdb', tmdb_id))
      ) || case when verified
        then jsonb_build_object('canonical_title_id', title_id) else '{}'::jsonb end
    ) order by any_watchlist desc, lower(coalesce(eff_details->>'title', (item).title)), canonical_key)
    from ranked
    where pick = 1 and any_match
  ), '[]'::jsonb);
end;
$$;

create or replace function public.get_home_shelf_catalogue(
  target_club_id uuid,
  device_preview boolean default false,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  catalogue_active boolean := public.feature_available('canonical_titles', identity_preview);
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
begin
  if not public.can_open_seasonal_club(target_club_id)
    or not public.feature_available('seasonal_spotlights', device_preview) then
    raise insufficient_privilege using message = 'Home shelf matches are unavailable.';
  end if;

  return (
    with candidates as materialized (
      select c.*,
        case when identity_active then media_catalogue.resolve_item_title_id(c.item) end as title_id,
        case when catalogue_active then media_catalogue.resolve_descriptive_details(c.item)
          else media_catalogue.item_descriptive_json(c.item) end as eff_details
      from public.seasonal_catalogue_candidates(target_club_id) c
    ), catalogue as materialized (
      select c.item, c.work_key, c.watchlisted, c.title_id,
        mt.id is not null as verified,
        coalesce(
          stm.tmdb_id,
          case when identity_active then media_catalogue.verified_tmdb_id(
            c.title_id, (c.item).type, (c.item).external_ids
          ) end,
          c.tmdb_id,
          cached.tmdb_id
        ) as tmdb_id,
        coalesce(stm.shelf_metadata, provider.shelf_metadata, cached.shelf_metadata, '{}'::jsonb) as metadata,
        coalesce(
          stm.include_override, cached.include_override, provider.include_override,
          coalesce(stm.christmas_match, false) or coalesce(cached.christmas_match, false)
            or coalesce(provider.christmas_match, false)
            or coalesce(
              case when catalogue_active then c.eff_details->>'title' end,
              (c.item).title
            ) ~* '\m(christmas|santa claus|noël)\M'
        ) as christmas_match,
        c.eff_details,
        media_catalogue.resolve_effective_star_rating(c.item, identity_active) as eff_rating
      from candidates c
      left join media_catalogue.media_titles mt on mt.id = c.title_id and mt.provisional_item_id is null
      left join public.seasonal_media_metadata cached on cached.work_key = c.work_key
      left join public.seasonal_media_metadata provider
        on provider.work_key = (c.item).type::text || ':tmdb:' || coalesce(c.tmdb_id, cached.tmdb_id)
      left join media_catalogue.seasonal_title_metadata stm
        on stm.title_id = c.title_id
    ), keyed as (
      select *,
        coalesce((item).type::text || ':tmdb:' || tmdb_id, work_key) as canonical_key
      from catalogue
    ), overrides as (
      select o.work_key, jsonb_object_agg(o.shelf_id, o.included) as matches
      from public.home_shelf_overrides o
      where exists (select 1 from keyed k where o.work_key in (k.canonical_key, k.work_key))
      group by o.work_key
    ), title_overrides as (
      select hsto.title_id, jsonb_object_agg(hsto.shelf_id, hsto.included) as matches
      from media_catalogue.home_shelf_title_overrides hsto
      where identity_active and exists (select 1 from keyed k where k.title_id = hsto.title_id)
      group by hsto.title_id
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', (item).id,
      'workKey', canonical_key,
      'watchlisted', watchlisted,
      'metadata', metadata,
      'christmasMatch', christmas_match,
      'overrides', coalesce(alias.matches, '{}'::jsonb) || coalesce(canonical.matches, '{}'::jsonb) || coalesce(tov.matches, '{}'::jsonb),
      'card', jsonb_build_object(
        'collection_id', (item).collection_id,
        'library_id', (item).library_id,
        'title', coalesce(eff_details->>'title', (item).title),
        'type', (item).type,
        'year', case when jsonb_typeof(eff_details->'year') = 'number' then (eff_details->>'year')::smallint end,
        'owned', (item).owned,
        'poster_url', eff_details->>'poster_url',
        'format', (item).format,
        'platforms', (item).platforms,
        'genres', coalesce(eff_details->'genres', '[]'::jsonb),
        'star_rating', eff_rating,
        'external_ids', jsonb_strip_nulls(jsonb_build_object('tmdb', tmdb_id))
      ) || case when k.verified
        then jsonb_build_object('canonical_title_id', k.title_id) else '{}'::jsonb end
    ) || case when k.verified
      then jsonb_build_object('canonicalTitleId', k.title_id) else '{}'::jsonb end), '[]'::jsonb)
    from keyed k
    left join overrides alias on alias.work_key = k.work_key
    left join overrides canonical on canonical.work_key = k.canonical_key
    left join title_overrides tov on tov.title_id = k.title_id
  );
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
      'notes', p.data->'notes', 'creator', p.data->'creator', 'director', p.data->'director',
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

create or replace function public.load_club_main_watchlist_context(
  target_owner_ids uuid[],
  catalogue_preview boolean,
  identity_preview boolean,
  target_club_id uuid
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  catalogue_active boolean := public.feature_available('canonical_titles', catalogue_preview or identity_preview);
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
begin
  if actor is null or not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  if not identity_active then
    raise insufficient_privilege using message = 'Canonical identity is not enabled.';
  end if;

  if target_club_id is not null and not exists (
    select 1 from public.club_memberships cm where cm.club_id = target_club_id and cm.user_id = actor
  ) then
    raise insufficient_privilege using message = 'Club membership is required.';
  end if;

  return (
    with scoped_owners as materialized (
      select distinct u.id as owner_id
      from unnest(coalesce(target_owner_ids, array[]::uuid[])) as u(id)
      where public.profile_is_active(u.id)
        and ((target_club_id is null and u.id = actor) or exists (
          select 1 from public.club_memberships cm where cm.club_id = target_club_id and cm.user_id = u.id
        ))
    ), visible_collections as materialized (
      select c.id, c.owner_id, c.title, c.description, c.book_description, c.game_description, c.updated_at
      from public.collections c
      join scoped_owners o on o.owner_id = c.owner_id
      where public.can_view_collection(c.id)
    ), mirrored_shelves as materialized (
      select s.id, s.collection_id, s.library_id, s.section, s.name, s.subtitle, s.is_queue_list,
        s.is_numbered, s.is_dated, s.date_order, s.position, s.deleted_at, s.is_required,
        s.show_in_main_watchlist, s.main_watchlist_position
      from public.shelves s
      join visible_collections c on c.id = s.collection_id
      join public.libraries l on l.id = s.library_id and l.deleted_at is null
      where s.section = 'screen' and s.deleted_at is null and s.show_in_main_watchlist
    ), visible_screen_media as materialized (
      select m.*
      from public.media_items m
      join visible_collections c on c.id = m.collection_id
      join public.libraries l on l.id = m.library_id and l.deleted_at is null
      where m.deleted_at is null and m.type in ('film', 'television')
    ), mirrored_memberships as materialized (
      select sm.shelf_id, sm.media_item_id, sm.position
      from public.shelf_media_items sm
      join mirrored_shelves s on s.id = sm.shelf_id
      join visible_screen_media m on m.id = sm.media_item_id and m.collection_id = s.collection_id
    ), available_reactions as materialized (
      select * from media_catalogue.project_work_reactions(
        (select array_agg(m.id) from visible_screen_media m), catalogue_active, true,
        array(select owner_id from scoped_owners)
      )
    ), media_keys as materialized (
      select m.id, media_catalogue.resolve_item_title_id(m) as title_id,
        public.media_reaction_work_key(m.type::text, m.title, m.year) as raw_key
      from visible_screen_media m
    ), reaction_matches as materialized (
      select mk.id, r.user_id, r.kind, r.work_key, r.title_id, r.source_item_id
      from media_keys mk
      join visible_screen_media m on m.id = mk.id
      join available_reactions r on (
        (r.title_id is not null and r.title_id = mk.title_id)
        or (r.title_id is null and not coalesce(media_catalogue.is_verified_title(mk.title_id), false)
          and (r.work_key = mk.raw_key or r.work_key = media_catalogue.effective_work_key(m, catalogue_active)))
      )
    ), chosen_media as materialized (
      select m.* from visible_screen_media m
      where exists (select 1 from mirrored_memberships mm where mm.media_item_id = m.id)
        or exists (
          select 1 from reaction_matches r
          where r.id = m.id and r.kind = 'priority' and (
            r.source_item_id = m.id or exists (
              select 1 from public.media_interest i where i.media_item_id = m.id and i.user_id = r.user_id
                and public.can_view_interest(i.media_item_id, i.user_id)
            )
          )
        )
    ), reactions as materialized (
      select distinct jsonb_strip_nulls(to_jsonb(r) - 'id' - 'source_item_id' || '{"state":"active"}'::jsonb) as row_data, r.user_id
      from reaction_matches r join chosen_media m on m.id = r.id
    ), interests as materialized (
      select i.media_item_id, i.user_id
      from public.media_interest i
      join scoped_owners o on o.owner_id = i.user_id
      join chosen_media m on m.id = i.media_item_id
      where public.can_view_media_reaction(i.user_id) and public.can_view_interest(i.media_item_id, i.user_id)
    )
    select jsonb_build_object(
      'collections', coalesce((select jsonb_agg(to_jsonb(c) order by c.owner_id) from visible_collections c), '[]'::jsonb),
      'shelves', coalesce((select jsonb_agg(to_jsonb(s) order by s.main_watchlist_position nulls last, s.position, s.id) from mirrored_shelves s), '[]'::jsonb),
      'memberships', coalesce((select jsonb_agg(to_jsonb(mm) order by mm.shelf_id, mm.position, mm.media_item_id) from mirrored_memberships mm), '[]'::jsonb),
      'media', coalesce((select jsonb_agg(
        media_catalogue.effective_media_json(m, catalogue_active, false, false, true)
        order by m.created_at, m.id
      ) from chosen_media m), '[]'::jsonb),
      'reactions', coalesce((select jsonb_agg(r.row_data) from reactions r), '[]'::jsonb),
      'interests', coalesce((select jsonb_agg(to_jsonb(i)) from interests i), '[]'::jsonb),
      'profiles', coalesce((select jsonb_agg(to_jsonb(p)) from public.public_profiles p where exists (
        select 1 from visible_collections c where c.owner_id = p.id
        union all select 1 from reactions r where r.user_id = p.id
        union all select 1 from interests i where i.user_id = p.id
      )), '[]'::jsonb)
    )
  );
end;
$$;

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
        select c.owner_id, m.id, m.star_rating, nullif(btrim(m.notes), '') as notes,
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
        select distinct on (owner_id) owner_id, notes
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
          rt.star_rating as rating, nt.notes,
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
        nullif(btrim(m.notes), '') as notes,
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
      select distinct on (owner_id) owner_id, notes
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
        rt.star_rating as rating, nt.notes,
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

create index if not exists item_map_title_id_idx on media_catalogue.item_map (title_id);

create or replace function media_catalogue.apply_canonical_star_rating(
  owner_user_id uuid,
  target_title_id uuid,
  rating_value numeric,
  anchor_item public.media_items,
  emit_activity boolean default true
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  txid xid8 := pg_current_xact_id();
  target_is_verified boolean := media_catalogue.is_verified_title(target_title_id);
  target_key text;
  personal media_catalogue.user_media_titles%rowtype;
  prior_rating numeric;
  had_conflict boolean := false;
  sibling_ids uuid[] := array[]::uuid[];
  sibling_libs uuid[] := array[]::uuid[];
  sibling_title_ids uuid[] := array[]::uuid[];
  event_kind text;
  ev_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('canonical_star:' || owner_user_id::text || ':' || target_title_id::text, 0));

  if not target_is_verified and anchor_item.year is not null then
    target_key := public.media_reaction_work_key(anchor_item.type::text, anchor_item.title, anchor_item.year::integer);
    perform pg_advisory_xact_lock(hashtextextended(anchor_item.collection_id::text || ':' || target_key, 0));
  end if;

  select * into personal
  from media_catalogue.user_media_titles
  where user_id = owner_user_id and title_id = target_title_id
  for update;

  if found then
    had_conflict := personal.rating_status = 'conflict';
    prior_rating := case when personal.rating_status = 'consistent' then personal.star_rating else anchor_item.star_rating end;
    update media_catalogue.user_media_titles
    set star_rating = rating_value,
        rating_status = case when rating_value is null then 'unrated' else 'consistent' end,
        managed_by_app = true,
        updated_at = statement_timestamp()
    where user_id = owner_user_id and title_id = target_title_id;
  else
    prior_rating := anchor_item.star_rating;
    insert into media_catalogue.user_media_titles (
      user_id, title_id, metadata_overrides, star_rating, rating_status, managed_by_app, updated_at
    ) values (
      owner_user_id, target_title_id, '{}'::jsonb, rating_value,
      case when rating_value is null then 'unrated' else 'consistent' end,
      true, statement_timestamp()
    );
  end if;

  if target_is_verified then
    sibling_title_ids := array[target_title_id];

    select coalesce(array_agg(m.id order by m.id), array[]::uuid[]),
           coalesce(array_agg(distinct m.library_id), array[]::uuid[])
    into sibling_ids, sibling_libs
    from media_catalogue.item_map im
    join public.media_items m on m.id = im.item_id
    where im.user_id = owner_user_id and im.title_id = target_title_id;
  else
    if anchor_item.year is null then
      sibling_ids := array[anchor_item.id];
      sibling_libs := array[anchor_item.library_id];
      sibling_title_ids := array[target_title_id];
    else
      select
        coalesce(array_agg(m.id order by m.id), array[]::uuid[]),
        coalesce(array_agg(distinct m.library_id), array[]::uuid[]),
        coalesce(array_agg(distinct im.title_id) filter (where im.title_id is not null), array[]::uuid[])
      into sibling_ids, sibling_libs, sibling_title_ids
      from public.media_items m
      left join media_catalogue.item_map im on im.item_id = m.id
      left join media_catalogue.media_titles mt on mt.id = im.title_id
      where m.collection_id = anchor_item.collection_id
        and m.type = anchor_item.type
        and (mt.id is null or mt.provisional_item_id is not null)
        and m.year = anchor_item.year
        and media_catalogue.provisional_items_can_share_rating(anchor_item, m);
    end if;

    if not (target_title_id = any(sibling_title_ids)) then
      sibling_title_ids := array_append(sibling_title_ids, target_title_id);
    end if;

    update media_catalogue.user_media_titles
    set star_rating = rating_value,
        rating_status = case when rating_value is null then 'unrated' else 'consistent' end,
        managed_by_app = true,
        updated_at = statement_timestamp()
    where user_id = owner_user_id
      and title_id = any(sibling_title_ids)
      and title_id <> target_title_id;
  end if;

  if not (anchor_item.id = any(sibling_ids)) then
    sibling_ids := array_append(sibling_ids, anchor_item.id);
    if not (anchor_item.library_id = any(sibling_libs)) then
      sibling_libs := array_append(sibling_libs, anchor_item.library_id);
    end if;
  end if;

  if exists (
    select 1 from media_catalogue.reconciliation_conflicts rc
    where rc.item_id = any(sibling_ids)
      and rc.kind = 'rating_disagreement'
      and rc.resolved_at is null
  ) then
    had_conflict := true;
    update media_catalogue.reconciliation_conflicts rc
    set resolved_fields = array['star_rating'],
        resolved_at = statement_timestamp()
    where rc.item_id = any(sibling_ids)
      and rc.kind = 'rating_disagreement'
      and rc.resolved_at is null;
  end if;

  insert into media_catalogue.rating_sync_context (transaction_id, media_item_id)
  select txid, unnest(sibling_ids)
  on conflict do nothing;

  update public.media_items
  set star_rating = rating_value
  where id = any(sibling_ids) and star_rating is distinct from rating_value;

  delete from media_catalogue.rating_sync_context
  where transaction_id = txid and media_item_id = any(sibling_ids);

  if emit_activity and (prior_rating is distinct from rating_value or had_conflict) then
    event_kind := case
      when rating_value is null then 'rating_removed'
      when prior_rating is null then 'rating_added'
      else 'rating_changed'
    end;
    perform public.append_media_activity(
      event_kind, statement_timestamp(), anchor_item,
      anchor_item.collection_id, null, anchor_item.library_id,
      to_jsonb(prior_rating), to_jsonb(rating_value)
    );
    select e.id into ev_id
    from public.media_activity_events e
    where e.actor_id = auth.uid() and e.media_item_id = anchor_item.id and e.activity_type = event_kind
    order by e.recorded_at desc, e.id desc
    limit 1;
    if ev_id is not null then
      insert into media_catalogue.activity_event_titles (event_id, title_id)
      values (ev_id, target_title_id)
      on conflict (event_id) do nothing;
    end if;
  end if;

  return jsonb_build_object(
    'star_rating', rating_value,
    'canonical_title_id', case when target_is_verified then target_title_id else null end,
    'affected_item_ids', to_jsonb(sibling_ids),
    'affected_library_ids', to_jsonb(sibling_libs),
    'rating_conflict_resolved', had_conflict
  );
end;
$$;

create or replace function public.inherit_matching_star_rating()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_key text;
  inherited_rating numeric(2,1);
begin
  if tg_op = 'UPDATE' and exists (
    select 1 from media_catalogue.internal_sync_context ctx
    where ctx.transaction_id = pg_current_xact_id_if_assigned()
      and ctx.media_item_id = new.id
  ) then
    return new;
  end if;

  if exists (
    select 1 from media_catalogue.rating_sync_context ctx
    where ctx.transaction_id = pg_current_xact_id_if_assigned()
      and ctx.media_item_id = new.id
  ) then
    return new;
  end if;

  target_key := public.media_reaction_work_key(new.type::text, new.title, new.year);
  if tg_op = 'UPDATE'
    and old.collection_id = new.collection_id
    and public.media_reaction_work_key(old.type::text, old.title, old.year) = target_key
  then
    return new;
  end if;

  if tg_op = 'INSERT' and new.star_rating is not null then
    return new;
  end if;

  if new.year is not null then
    perform pg_advisory_xact_lock(hashtextextended(new.collection_id::text || ':' || target_key, 0));
  end if;

  select item.star_rating into inherited_rating
  from public.media_items item
  left join media_catalogue.item_map im on im.item_id = item.id
  left join media_catalogue.media_titles mt on mt.id = im.title_id
  where item.collection_id = new.collection_id
    and item.id <> new.id
    and item.type = new.type
    and (mt.id is null or mt.provisional_item_id is not null)
    and item.year = new.year
    and media_catalogue.provisional_items_can_share_rating(new, item)
  order by item.updated_at desc nulls last, item.id
  limit 1;

  if found then
    new.star_rating := inherited_rating;
  end if;
  return new;
end;
$$;

create or replace function public.sync_matching_star_ratings()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_key text;
  current_rating numeric(2,1);
  mapped media_catalogue.item_map%rowtype;
  identity_active boolean := public.feature_available('canonical_identity', false);
begin
  if exists (
    select 1 from media_catalogue.rating_sync_context ctx
    where ctx.transaction_id = pg_current_xact_id_if_assigned()
      and ctx.media_item_id = new.id
  ) then
    return new;
  end if;

  if tg_op = 'UPDATE' and identity_active then
    select * into mapped from media_catalogue.item_map where item_id = new.id;
    if found then
      perform media_catalogue.apply_canonical_star_rating(mapped.user_id, mapped.title_id, new.star_rating, new, false);
      return new;
    end if;
  end if;

  target_key := public.media_reaction_work_key(new.type::text, new.title, new.year);
  if new.year is not null then
    perform pg_advisory_xact_lock(hashtextextended(new.collection_id::text || ':' || target_key, 0));
  end if;

  select item.star_rating into current_rating
  from public.media_items item
  where item.id = new.id;

  update public.media_items item
  set star_rating = current_rating
  where item.collection_id = new.collection_id
    and item.id <> new.id
    and item.type = new.type
    and item.year = new.year
    and media_catalogue.provisional_items_can_share_rating(new, item)
    and (
      not identity_active
      or not exists (
        select 1
        from media_catalogue.item_map im
        join media_catalogue.media_titles mt on mt.id = im.title_id
        where im.item_id = item.id and mt.provisional_item_id is null
      )
    )
    and item.star_rating is distinct from current_rating;

  if not identity_active and tg_op = 'UPDATE' and pg_trigger_depth() = 1
    and old.collection_id = new.collection_id
    and public.media_reaction_work_key(old.type::text, old.title, old.year) = target_key
  then
    perform media_catalogue.mirror_legacy_star_rating(new);
  end if;

  return new;
end;
$$;

create or replace function public.load_collection_library(
  target_collection_id uuid,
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
    select c.* from public.collections c where c.id = target_collection_id and public.can_view_collection(c.id)
      and (auth.uid() is null or public.profile_is_active(auth.uid())) limit 1
  ), active_libraries as materialized (
    select l.* from public.libraries l join visible_collection c on c.id = l.collection_id where l.deleted_at is null
  ), chosen as materialized (
    select l.* from active_libraries l order by (l.id = target_library_id) desc,
      (l.is_protected and l.type = 'screen') desc, l.is_protected desc, l.position, l.created_at, l.id limit 1
  ), library_shelves as materialized (
    select s.*,
      public.shelf_collaboration_is_active(s.id, auth.uid()) as can_collaborate,
      exists(select 1 from public.shelf_collaborations sc where sc.shelf_id = s.id and sc.active
        and public.collaboration_socially_eligible((select owner_id from visible_collection), sc.collaborator_id)) as collaborative,
      case when (select owner_id from visible_collection) = auth.uid() or public.is_admin() then coalesce((
        select jsonb_agg(sc.collaborator_id order by sc.invited_at)
        from public.shelf_collaborations sc where sc.shelf_id = s.id and sc.active
          and public.collaboration_socially_eligible((select owner_id from visible_collection), sc.collaborator_id)
      ), '[]'::jsonb) else '[]'::jsonb end as collaborator_ids
    from public.shelves s join chosen l on l.id = s.library_id
    where s.deleted_at is null or public.can_manage_collection(s.collection_id)
  ), library_media as materialized (
    select m.* from public.media_items m
    join chosen l on l.collection_id = m.collection_id
    join active_libraries home on home.id = m.library_id and home.type = l.type
    where (m.library_id = l.id and (m.deleted_at is null or public.can_manage_collection(m.collection_id)))
      or (m.deleted_at is null and exists (
      select 1 from public.shelf_media_items sm join library_shelves s on s.id = sm.shelf_id
      where sm.media_item_id = m.id and s.deleted_at is null
    ))
  ), memberships as materialized (
    select sm.* from public.shelf_media_items sm
    join library_media m on m.id = sm.media_item_id
    join public.shelves s on s.id = sm.shelf_id and s.deleted_at is null
    join active_libraries l on l.id = s.library_id
    join chosen library on library.type = l.type
  ), interests as materialized (
    select i.* from public.media_interest i
    join library_media m on m.id = i.media_item_id
    where public.can_view_interest(i.media_item_id, i.user_id)
  ), reactions as materialized (
    select distinct jsonb_strip_nulls(to_jsonb(r) - 'source_item_id' || '{"state":"active"}'::jsonb) as row_data, r.user_id
    from media_catalogue.project_work_reactions(
      (select array_agg(m.id) from library_media m), (select catalogue_active from flags), (select identity_active from flags), null
    ) r
  )
  select case when not exists(select 1 from visible_collection) then null else jsonb_build_object(
    'collection', (select to_jsonb(c) from visible_collection c),
    'libraries', coalesce((select jsonb_agg(to_jsonb(l) order by l.is_protected desc, l.position, l.created_at, l.id) from active_libraries l), '[]'::jsonb),
    'library', (select to_jsonb(l) from chosen l),
    'shelves', coalesce((select jsonb_agg(to_jsonb(s) order by s.position, s.id) from library_shelves s), '[]'::jsonb),
    'media', coalesce((select jsonb_agg(
      media_catalogue.effective_media_json(
        m,
        (select catalogue_active from flags),
        (select owner_id from visible_collection) = auth.uid(),
        false,
        (select identity_active from flags)
      ) order by m.created_at, m.id
    ) from library_media m), '[]'::jsonb),
    'memberships', coalesce((select jsonb_agg(to_jsonb(sm) order by sm.position, sm.media_item_id) from memberships sm), '[]'::jsonb),
    'interests', coalesce((select jsonb_agg(to_jsonb(i)) from interests i), '[]'::jsonb),
    'reactions', coalesce((select jsonb_agg(r.row_data) from reactions r), '[]'::jsonb),
    'profiles', coalesce((select jsonb_agg(to_jsonb(p)) from public.public_profiles p where exists(
      select 1 from interests i where i.user_id = p.id
      union all select 1 from reactions r where r.user_id = p.id
      union all select 1 from library_media m where m.contributor_id = p.id
    )), '[]'::jsonb)
  ) || case when not (select identity_active from flags)
    then '{"legacy_reaction_identity":true}'::jsonb else '{}'::jsonb end end;
$$;

create or replace function public.load_collection_section(
  target_collection_id uuid,
  target_section public.media_section,
  catalogue_preview boolean default false,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  apply_effective boolean := public.feature_available('canonical_titles', catalogue_preview or identity_preview);
  apply_identity boolean := public.feature_available('canonical_identity', identity_preview);
  is_owner boolean;
  payload jsonb;
  reaction_rows jsonb := '[]'::jsonb;
  reaction_profiles jsonb := '[]'::jsonb;
begin
  select (c.owner_id = auth.uid()) into is_owner
  from public.collections c
  where c.id = target_collection_id and public.can_view_collection(c.id);
  if not found or (auth.uid() is not null and not public.profile_is_active(auth.uid())) then
    return null;
  end if;

  with visible_collection as materialized (
    select c.* from public.collections c
    where c.id = target_collection_id and public.can_view_collection(c.id)
    limit 1
  ), section_shelves as materialized (
    select s.id, s.section, s.name, s.subtitle, s.is_queue_list, s.is_numbered, s.is_dated, s.position,
      s.deleted_at, s.is_required, s.show_in_main_watchlist, s.main_watchlist_position
    from public.shelves s join visible_collection c on c.id = s.collection_id
    where s.section = target_section
      and (public.can_manage_collection(s.collection_id) or (
        s.deleted_at is null and exists (select 1 from public.libraries l where l.id = s.library_id and l.deleted_at is null)
      ))
  ), section_media as materialized (
    select m.*
    from public.media_items m join visible_collection c on c.id = m.collection_id
    where case target_section when 'screen' then m.type in ('film', 'television')
      when 'book' then m.type = 'book' when 'game' then m.type = 'game' end
      and (public.can_manage_collection(m.collection_id) or (
        m.deleted_at is null and exists (select 1 from public.libraries l where l.id = m.library_id and l.deleted_at is null)
      ))
  ), section_memberships as materialized (
    select smi.shelf_id, smi.media_item_id, smi.position
    from public.shelf_media_items smi join section_shelves s on s.id = smi.shelf_id
    join section_media m on m.id = smi.media_item_id
  ), section_interests as materialized (
    select i.media_item_id, i.user_id from public.media_interest i
    join section_media m on m.id = i.media_item_id
    where public.can_view_interest(i.media_item_id, i.user_id)
  )
  select jsonb_build_object(
    'collection', (select to_jsonb(c) from visible_collection c),
    'shelves', coalesce((select jsonb_agg(to_jsonb(s) order by s.position, s.id) from section_shelves s), '[]'::jsonb),
    'media', coalesce((select jsonb_agg(
      (select jsonb_build_object(
        'id', e->>'id', 'legacy_id', e->'legacy_id', 'collection_id', e->>'collection_id',
        'type', e->>'type', 'title', e->>'title', 'year', e->'year',
        'status', e->'status', 'priority', e->'priority', 'poster_url', e->'poster_url',
        'creator', e->'creator', 'format', e->'format', 'platforms', e->'platforms',
        'rating', e->'rating', 'star_rating', e->'star_rating', 'owned', e->'owned',
        'logged_on', e->'logged_on', 'deleted_at', e->'deleted_at',
        'created_at', e->'created_at', 'updated_at', e->'updated_at'
      ) || case when e ? 'canonical_title_id' then jsonb_build_object('canonical_title_id', e->'canonical_title_id') else '{}'::jsonb end
      from (select media_catalogue.effective_media_json(m, apply_effective, is_owner, false, apply_identity) as e) projected)
      order by m.created_at, m.id
    ) from section_media m), '[]'::jsonb),
    'memberships', coalesce((select jsonb_agg(to_jsonb(sm) order by sm.position, sm.media_item_id) from section_memberships sm), '[]'::jsonb),
    'interests', coalesce((select jsonb_agg(to_jsonb(i)) from section_interests i), '[]'::jsonb),
    'reactions', '[]'::jsonb,
    'profiles', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name))
      from public.public_profiles p where exists (select 1 from section_interests i where i.user_id = p.id)), '[]'::jsonb)
  ) into payload;

  if payload is null or auth.uid() is null then return payload; end if;

  select coalesce(jsonb_agg(distinct jsonb_strip_nulls(to_jsonb(r) - 'source_item_id' || '{"state":"active"}'::jsonb)), '[]'::jsonb)
  into reaction_rows
  from media_catalogue.project_work_reactions(
    (select array_agg((entry->>'id')::uuid) from jsonb_array_elements(payload->'media') entry),
    apply_effective, apply_identity
  ) r;

  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name)), '[]'::jsonb)
  into reaction_profiles from public.public_profiles p
  where exists (select 1 from jsonb_array_elements(reaction_rows) reaction where reaction->>'user_id' = p.id::text);

  return payload || jsonb_build_object(
    'reactions', reaction_rows,
    'profiles', coalesce(payload->'profiles', '[]'::jsonb) || reaction_profiles
  ) || case when not apply_identity then '{"legacy_reaction_identity":true}'::jsonb else '{}'::jsonb end;
end;
$$;

commit;
