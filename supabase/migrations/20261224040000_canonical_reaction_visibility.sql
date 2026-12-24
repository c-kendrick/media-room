-- Verified reaction reads and the operator reconciliation use the same evidence.
-- None of the private helpers below is a client RPC.
create or replace function media_catalogue.reaction_source_is_available(item public.media_items, reactor uuid)
returns boolean language sql stable set search_path = '' as $$
  select item.deleted_at is null
    and public.profile_is_active(reactor)
    and exists (
      select 1 from public.collections c
      join public.libraries l on l.id = item.library_id and l.collection_id = c.id
      where c.id = item.collection_id and l.deleted_at is null
        and public.profile_is_active(c.owner_id)
        and (
          c.owner_id = reactor or c.slug = 'kits-collection'
          or exists (select 1 from public.profiles p where p.id = reactor and p.role = 'admin')
          or exists (
            select 1 from public.friendships f
            where f.user_low = least(reactor, c.owner_id) and f.user_high = greatest(reactor, c.owner_id)
          )
          or exists (
            select 1 from public.club_memberships mine
            join public.club_memberships theirs using (club_id)
            where mine.user_id = reactor and theirs.user_id = c.owner_id
          )
        )
    );
$$;

create or replace function media_catalogue.verified_legacy_reaction_links(target_users uuid[] default null)
returns table (
  user_id uuid, kind text, work_key text, title_id uuid, source_item_id uuid,
  explicit_source boolean, state text, created_at timestamptz, updated_at timestamptz
)
language sql stable set search_path = '' as $$
  with legacy as materialized (
    select r.*, s.media_item_id as source_id
    from public.media_reactions r
    left join public.media_social_reaction_sources s using (user_id, kind, work_key)
    where (target_users is null or r.user_id = any(target_users))
      and public.profile_is_active(r.user_id)
  ), owned_evidence as (
    select r.user_id, r.kind, r.work_key, m.id, evidence.title_id,
      media_catalogue.reaction_source_is_available(m, r.user_id) as available
    from legacy r
    join public.collections c on c.owner_id = r.user_id
    join public.media_items m on m.collection_id = c.id and m.type::text = r.media_type
    cross join lateral (select media_catalogue.resolve_item_title_id(m) as title_id) evidence
    where r.source_id is null and r.media_year is not null
      and public.media_reaction_work_key(m.type::text, m.title, m.year) = r.work_key
  ), unique_owned as (
    select e.user_id, e.kind, e.work_key, min(e.title_id::text)::uuid as title_id,
      min(e.id::text) filter (where e.available)::uuid as source_item_id
    from owned_evidence e
    group by e.user_id, e.kind, e.work_key
    having count(distinct e.title_id) = 1
      and bool_and(coalesce(media_catalogue.is_verified_title(e.title_id), false))
      and bool_or(e.available)
  ), resolved as (
    select r.*, evidence.title_id, src.id as evidence_id, true as explicit_source
    from legacy r
    join public.media_items src on src.id = r.source_id and src.type::text = r.media_type
    cross join lateral (select media_catalogue.resolve_item_title_id(src) as title_id) evidence
    where media_catalogue.reaction_source_is_available(src, r.user_id)
      and media_catalogue.is_verified_title(evidence.title_id)
    union all
    select r.*, u.title_id, u.source_item_id, false
    from legacy r join unique_owned u using (user_id, kind, work_key)
    where not exists (
      select 1 from public.media_items m
      join media_catalogue.item_map im on im.item_id = m.id
      where m.type::text = r.media_type and m.year = r.media_year
        and public.media_reaction_work_key(m.type::text, m.title, m.year) = r.work_key
        and im.title_id <> u.title_id and media_catalogue.is_verified_title(im.title_id)
    )
      and not exists (
        select 1 from media_catalogue.media_titles t
        where t.id <> u.title_id and t.media_type::text = r.media_type and t.provisional_item_id is null
          and public.media_reaction_work_key(t.media_type::text, t.defaults->>'title',
            (t.defaults->>'year')::integer) = r.work_key
      )
  )
  select r.user_id, r.kind, r.work_key, r.title_id, r.evidence_id, r.explicit_source,
    r.state, r.created_at, r.updated_at
  from resolved r;
$$;

create or replace function media_catalogue.visible_verified_reactions(target_titles uuid[], target_users uuid[])
returns table (user_id uuid, kind text, title_id uuid, work_key text, source_item_id uuid, state text)
language sql stable set search_path = '' as $$
  with candidates as materialized (
    select l.*, count(*) over (partition by l.user_id, l.kind, l.title_id) as matches
    from media_catalogue.verified_legacy_reaction_links(target_users) l
    where l.title_id = any(target_titles)
  )
  select tr.user_id, tr.kind, tr.title_id, tr.legacy_work_key, coalesce(src.id, owned_source.id), tr.state
  from media_catalogue.title_reactions tr
  left join public.media_items src on src.id = tr.source_media_item_id
  left join lateral (
    select m.id from public.collections c
    join public.media_items m on m.collection_id = c.id
    where tr.source_media_item_id is null and c.owner_id = tr.user_id
      and public.media_social_item_is_visible(m)
      and media_catalogue.resolve_item_title_id(m) = tr.title_id
    order by (public.media_reaction_work_key(m.type::text, m.title, m.year) = tr.legacy_work_key) desc nulls last, m.id
    limit 1
  ) owned_source on true
  where tr.title_id = any(target_titles)
    and (target_users is null or tr.user_id = any(target_users))
    and media_catalogue.is_verified_title(tr.title_id)
    and public.can_view_media_reaction(tr.user_id)
    and (
      (src.id is not null and public.media_social_item_is_visible(src)
        and media_catalogue.reaction_source_is_available(src, tr.user_id)
        and media_catalogue.resolve_item_title_id(src) = tr.title_id)
      or owned_source.id is not null
    )
  union all
  select l.user_id, l.kind, l.title_id, l.work_key, src.id, l.state
  from candidates l
  join public.media_items src on src.id = l.source_item_id
  where l.matches = 1 and public.can_view_media_reaction(l.user_id)
    and public.media_social_item_is_visible(src)
    and not exists (
      select 1 from media_catalogue.title_reactions tr
      where (tr.user_id, tr.kind, tr.title_id) = (l.user_id, l.kind, l.title_id)
    );
$$;

create or replace function media_catalogue.reconcile_verified_reactions()
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  added bigint;
  review bigint;
begin
  -- A separate operator action. Avoid racing canonical and legacy writes.
  lock table media_catalogue.title_reactions, public.media_reactions,
    public.media_social_reaction_sources in share row exclusive mode nowait;

  with candidates as (
    select l.*, count(*) over (partition by l.user_id, l.kind, l.title_id) as matches
    from media_catalogue.verified_legacy_reaction_links() l
  )
  insert into media_catalogue.title_reactions (
    user_id, kind, title_id, state, source_media_item_id, legacy_work_key, created_at, updated_at
  )
  select user_id, kind, title_id, state, case when explicit_source then source_item_id end,
    work_key, created_at, updated_at
  from candidates where matches = 1
  on conflict (user_id, kind, title_id) do nothing;
  get diagnostics added = row_count;

  select count(*) into review from public.media_reactions r
  where not exists (
    select 1 from media_catalogue.title_reactions tr
    where (tr.user_id, tr.kind, tr.legacy_work_key) = (r.user_id, r.kind, r.work_key)
  );
  return jsonb_build_object('seeded_reactions', added, 'unlinked_legacy_reactions', review);
end;
$$;

revoke all on function media_catalogue.reaction_source_is_available(public.media_items, uuid),
  media_catalogue.verified_legacy_reaction_links(uuid[]),
  media_catalogue.visible_verified_reactions(uuid[], uuid[]),
  media_catalogue.reconcile_verified_reactions() from public, anon, authenticated;

create or replace function media_catalogue.project_work_reactions(
  target_items uuid[], catalogue_active boolean, identity_active boolean, target_users uuid[] default null
)
returns table (user_id uuid, kind text, work_key text, title_id uuid, source_item_id uuid)
language sql stable set search_path = '' as $$
  with keys as materialized (
    select m.id, media_catalogue.resolve_item_title_id(m) as title_id,
      media_catalogue.effective_work_key(m, catalogue_active) as effective_key,
      public.media_reaction_work_key(m.type::text, m.title, m.year) as raw_key
    from public.media_items m
    where m.id = any(target_items) and public.media_social_item_is_visible(m)
  ), verified as (
    select distinct on (r.user_id, r.kind, r.title_id)
      r.user_id, r.kind, k.effective_key as work_key, r.title_id, r.source_item_id
    from media_catalogue.visible_verified_reactions(
      (select array_agg(distinct k.title_id) from keys k where identity_active), target_users
    ) r
    join keys k on k.title_id = r.title_id
    where r.state = 'active'
    order by r.user_id, r.kind, r.title_id, k.id
  ), provisional as (
    select distinct tr.user_id, tr.kind, k.effective_key as work_key, null::uuid as title_id, src.id
    from media_catalogue.title_reactions tr
    join keys k on k.title_id = tr.title_id
    join public.media_items src on src.id = tr.source_media_item_id
    where identity_active and not media_catalogue.is_verified_title(tr.title_id)
      and tr.state = 'active' and public.can_view_media_reaction(tr.user_id)
      and (target_users is null or tr.user_id = any(target_users))
      and public.media_social_item_is_visible(src)
      and media_catalogue.reaction_source_is_available(src, tr.user_id)
  ), legacy as (
    select r.user_id, r.kind, r.work_key, null::uuid as title_id, src.id
    from public.media_reactions r
    left join public.media_social_reaction_sources s using (user_id, kind, work_key)
    left join public.media_items src on src.id = s.media_item_id
    where r.state = 'active' and public.can_view_media_reaction(r.user_id)
      and (target_users is null or r.user_id = any(target_users))
      and (not identity_active or s.media_item_id is null or (
        public.media_social_item_is_visible(src)
        and media_catalogue.reaction_source_is_available(src, r.user_id)
        and not coalesce(media_catalogue.is_verified_title(media_catalogue.resolve_item_title_id(src)), false)
      ))
      and exists (
        select 1 from keys k
        where (k.raw_key = r.work_key or (identity_active and k.effective_key = r.work_key))
          and (not identity_active or not coalesce(media_catalogue.is_verified_title(k.title_id), false))
          and not (identity_active and exists (
            select 1 from media_catalogue.title_reactions tr
            where (tr.user_id, tr.kind, tr.title_id) = (r.user_id, r.kind, k.title_id)
          ))
      )
  )
  select * from verified union select * from provisional union select * from legacy;
$$;

revoke all on function media_catalogue.project_work_reactions(uuid[], boolean, boolean, uuid[])
  from public, anon, authenticated;

create or replace function media_catalogue.reconcile_consumer_identities()
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  seeded_reactions bigint := 0;
  ambiguous_reactions bigint := 0;
  seeded_requests bigint := 0;
  seeded_favourites bigint := 0;
  seeded_seasonal_meta bigint := 0;
  seeded_seasonal_overrides bigint := 0;
  seeded_activity_links bigint := 0;
  reaction_result jsonb;
begin
  perform pg_advisory_xact_lock(244, 3);

  reaction_result := media_catalogue.reconcile_verified_reactions();
  seeded_reactions := (reaction_result->>'seeded_reactions')::bigint;
  ambiguous_reactions := (reaction_result->>'unlinked_legacy_reactions')::bigint;

  -- 2. Seed watchlist_request_titles from mapped request media_item_id.
  insert into media_catalogue.watchlist_request_titles (request_id, title_id)
  select wr.id, im.title_id
  from public.watchlist_requests wr
  join media_catalogue.item_map im on im.item_id = wr.media_item_id
  on conflict (request_id) do nothing;
  get diagnostics seeded_requests = row_count;

  -- 3. Seed title_favourites from club_favourites.
  insert into media_catalogue.title_favourites (user_id, title_id, preferred_media_item_id, updated_at)
  select cf.user_id, im.title_id, cf.media_item_id, statement_timestamp()
  from public.club_favourites cf
  join media_catalogue.item_map im on im.item_id = cf.media_item_id
  on conflict (user_id) do nothing;
  get diagnostics seeded_favourites = row_count;

  -- 4. Seed seasonal_title_metadata from verified TMDB keys only.
  insert into media_catalogue.seasonal_title_metadata (
    title_id, tmdb_id, christmas_match, include_override, checked_at, shelf_metadata, shelf_checked_at
  )
  select distinct on (ti.title_id)
    ti.title_id,
    ti.work_id,
    smm.christmas_match,
    smm.include_override,
    smm.checked_at,
    smm.shelf_metadata,
    smm.shelf_checked_at
  from public.seasonal_media_metadata smm
  join media_catalogue.title_identities ti
    on ti.provider = 'tmdb'
   and smm.work_key = ti.media_type::text || ':tmdb:' || ti.work_id
  join media_catalogue.media_titles mt
    on mt.id = ti.title_id and mt.provisional_item_id is null
  order by ti.title_id, smm.checked_at desc nulls last
  on conflict (title_id) do nothing;
  get diagnostics seeded_seasonal_meta = row_count;

  -- 5. Seed home_shelf_title_overrides from verified TMDB keys only.
  insert into media_catalogue.home_shelf_title_overrides (
    title_id, shelf_id, included, reason
  )
  select ti.title_id, hso.shelf_id, hso.included, hso.reason
  from public.home_shelf_overrides hso
  join media_catalogue.title_identities ti
    on ti.provider = 'tmdb'
   and hso.work_key = ti.media_type::text || ':tmdb:' || ti.work_id
  join media_catalogue.media_titles mt
    on mt.id = ti.title_id and mt.provisional_item_id is null
  on conflict (title_id, shelf_id) do nothing;
  get diagnostics seeded_seasonal_overrides = row_count;

  -- 6. Seed activity_event_titles strictly from mapped media_item_id (immutable snapshots untouched).
  insert into media_catalogue.activity_event_titles (event_id, title_id)
  select e.id, im.title_id
  from public.media_activity_events e
  join media_catalogue.item_map im on im.item_id = e.media_item_id
  on conflict (event_id) do nothing;
  get diagnostics seeded_activity_links = row_count;

  return jsonb_build_object(
    'seeded_reactions', seeded_reactions,
    'ambiguous_reactions', ambiguous_reactions,
    'seeded_requests', seeded_requests,
    'seeded_favourites', seeded_favourites,
    'seeded_seasonal_metadata', seeded_seasonal_meta,
    'seeded_seasonal_overrides', seeded_seasonal_overrides,
    'seeded_activity_links', seeded_activity_links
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
      where public.media_social_item_is_visible(m)
        and (
          (target_is_verified and im.title_id = target_title_id)
          or m.id = target.id
          or (
            (not target_is_verified or im.title_id is null or not media_catalogue.is_verified_title(im.title_id))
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
  ) end;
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
  );
end;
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
        media_catalogue.effective_work_key(m, catalogue_active) as effective_key,
        public.media_reaction_work_key(m.type::text, m.title, m.year) as raw_key
      from visible_screen_media m
    ), reaction_matches as materialized (
      select mk.id, r.user_id, r.kind, r.work_key, r.title_id, r.source_item_id
      from media_keys mk
      join available_reactions r on (
        (r.title_id is not null and r.title_id = mk.title_id)
        or (r.title_id is null and not coalesce(media_catalogue.is_verified_title(mk.title_id), false)
          and r.work_key in (mk.raw_key, mk.effective_key))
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

-- Existing clients can supply an owner set within one shared club or read their own watchlist.
create or replace function public.load_club_main_watchlist_context(
  target_owner_ids uuid[],
  catalogue_preview boolean default false,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  club uuid;
begin
  if exists (select 1 from unnest(target_owner_ids) o(id) where o.id <> actor) then
    select mine.club_id into club
    from public.club_memberships mine
    where mine.user_id = actor and not exists (
      select 1 from unnest(target_owner_ids) o(id)
      where not exists (
        select 1 from public.club_memberships cm where cm.club_id = mine.club_id and cm.user_id = o.id
      )
    )
    order by mine.club_id limit 1;
    if club is null then
      raise insufficient_privilege using message = 'A shared Club is required.';
    end if;
  end if;
  return public.load_club_main_watchlist_context(target_owner_ids, catalogue_preview, identity_preview, club);
end;
$$;

revoke all on function public.load_club_main_watchlist_context(uuid[], boolean, boolean, uuid) from public, anon;
grant execute on function public.load_club_main_watchlist_context(uuid[], boolean, boolean, uuid) to authenticated;

create or replace function media_catalogue.can_manage_watchlist_club(target_club_id uuid, target_owner_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.clubs cl
    join public.club_memberships mine on mine.club_id = cl.id and mine.user_id = cl.owner_id
    join public.club_memberships theirs on theirs.club_id = cl.id and theirs.user_id = target_owner_id
    where cl.id = target_club_id and cl.owner_id = auth.uid()
      and public.profile_is_active(cl.owner_id) and public.profile_is_active(theirs.user_id)
  );
$$;

create or replace function media_catalogue.watchlist_stamp_candidates(
  target_key text, target_title uuid, target_club_id uuid
)
returns table (user_id uuid, work_key text)
language sql stable set search_path = '' as $$
  with people as materialized (
    select p.id from public.profiles p where public.can_view_media_reaction(p.id)
      and (target_club_id is null or exists (
        select 1 from public.club_memberships cm where cm.club_id = target_club_id and cm.user_id = p.id
      ))
  ), verified as (
    select r.user_id, coalesce(r.work_key, target_key) as work_key
    from media_catalogue.visible_verified_reactions(
      case when media_catalogue.is_verified_title(target_title) then array[target_title] else array[]::uuid[] end,
      array(select id from people)
    ) r
    where r.kind = 'priority' and r.state = 'active'
  ), legacy as (
    select r.user_id, r.work_key from public.media_reactions r
    join people p on p.id = r.user_id
    left join public.media_social_reaction_sources s using (user_id, kind, work_key)
    left join public.media_items src on src.id = s.media_item_id
    where r.kind = 'priority' and r.state = 'active' and r.work_key = target_key
      and not coalesce(media_catalogue.is_verified_title(target_title), false)
      and (s.media_item_id is null or (
        public.media_social_item_is_visible(src)
        and media_catalogue.reaction_source_is_available(src, r.user_id)
        and (target_title is null or not coalesce(
          media_catalogue.is_verified_title(media_catalogue.resolve_item_title_id(src)), false
        ))
      ))
  )
  select * from verified union select * from legacy;
$$;

create or replace function media_catalogue.pending_watchlist_stamp_count(
  target_item_id uuid, target_title_id uuid, target_club_id uuid
)
returns integer language sql stable set search_path = '' as $$
  select count(*)::integer
  from public.watchlist_requests wr
  left join media_catalogue.watchlist_request_titles wt on wt.request_id = wr.id
  where wr.request_type = 'priority_stamp_removal' and wr.status = 'pending'
    and wr.requester_id = auth.uid() and wr.club_id is not distinct from target_club_id
    and public.can_view_media_reaction(wr.target_user_id)
    and (target_club_id is null or exists (
      select 1 from public.club_memberships cm
      where cm.club_id = target_club_id and cm.user_id = wr.target_user_id
    ))
    and (wr.media_item_id = target_item_id or wt.title_id = target_title_id);
$$;

revoke all on function media_catalogue.can_manage_watchlist_club(uuid, uuid),
  media_catalogue.watchlist_stamp_candidates(text, uuid, uuid),
  media_catalogue.pending_watchlist_stamp_count(uuid, uuid, uuid) from public, anon, authenticated;

create or replace function public.club_work_is_topmost(
  target_club_id uuid,
  target_work_key text,
  target_title_id uuid default null,
  identity_preview boolean default false
)
returns boolean language sql stable security definer set search_path = '' as $$
  with members as (
    select cm.user_id
    from public.club_memberships cm
    join public.profiles p on p.id = cm.user_id
    where cm.club_id = target_club_id
      and p.approved_at is not null and p.rejected_at is null and p.deactivated_at is null
  ), stamped as (
    select s.user_id
    from media_catalogue.watchlist_stamp_candidates(target_work_key, target_title_id, target_club_id) s
  ), demand as (
    select user_id from stamped
    union
    select c.owner_id
    from public.collections c
    join members m on m.user_id = c.owner_id
    join public.shelves s on s.collection_id = c.id and s.show_in_main_watchlist and s.deleted_at is null
    join public.shelf_media_items smi on smi.shelf_id = s.id
    join public.media_items mi on mi.id = smi.media_item_id and mi.deleted_at is null
    where public.media_social_item_is_visible(mi) and public.can_view_shelf(s.id)
      and case when media_catalogue.is_verified_title(target_title_id)
        then media_catalogue.resolve_item_title_id(mi) = target_title_id
        else public.media_reaction_work_key(mi.type::text, mi.title, mi.year) = target_work_key
      end
  )
  select exists (select 1 from stamped) or (select count(*) > 1 from demand);
$$;

create or replace function media_catalogue.legacy_mirror_matches_title(
  reactor uuid, reaction_kind text, legacy_key text, verified_title_id uuid
)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.media_social_reaction_sources s
    join public.media_items m on m.id = s.media_item_id
    where (s.user_id, s.kind, s.work_key) = (reactor, reaction_kind, legacy_key)
      and media_catalogue.resolve_item_title_id(m) = verified_title_id
  ) or exists (
    select 1 from media_catalogue.verified_legacy_reaction_links(array[reactor]) l
    where l.kind = reaction_kind and l.work_key = legacy_key and l.title_id = verified_title_id
  );
$$;

revoke all on function media_catalogue.legacy_mirror_matches_title(uuid, text, text, uuid)
  from public, anon, authenticated;

create or replace function public.request_priority_stamp_removal(
  target_media_item_id uuid,
  target_club_id uuid default null,
  identity_preview boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  target_media public.media_items%rowtype;
  owner_id uuid;
  target_key text;
  target_title_id uuid;
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
  is_on_main_watchlist boolean;
  stamp_user uuid;
  stamp_key text;
  created_count integer := 0;
  awaiting_count integer := 0;
  cleared_count integer := 0;
  req_id uuid;
  stamp_now timestamptz := statement_timestamp();
begin
  if not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  select * into target_media from public.media_items where id = target_media_item_id and deleted_at is null;
  if not found or not public.media_social_item_is_visible(target_media) then
    raise insufficient_privilege using message = 'Visible active media item required.';
  end if;
  select c.owner_id into owner_id from public.collections c where c.id = target_media.collection_id;
  if target_media.type not in ('film', 'television') then
    raise invalid_parameter_value using message = 'Priority Stamps apply only to Film & TV.';
  end if;

  target_title_id := case when identity_active then media_catalogue.resolve_item_title_id(target_media) end;
  target_key := public.media_reaction_work_key(target_media.type::text, target_media.title, target_media.year::integer);

  select exists (
    select 1 from public.shelf_media_items smi
    join public.shelves s on s.id = smi.shelf_id
    where smi.media_item_id = target_media.id and s.deleted_at is null and s.show_in_main_watchlist
  ) into is_on_main_watchlist;

  if owner_id = actor and not is_on_main_watchlist then
    target_club_id := null;
  elsif target_club_id is not null then
    if not media_catalogue.can_manage_watchlist_club(target_club_id, owner_id) then
      raise insufficient_privilege using message = 'Only the Club owner can request stamp removal from Topmost Watchlist.';
    end if;
    if not public.club_work_is_topmost(target_club_id, target_key, target_title_id, identity_preview) then
      awaiting_count := media_catalogue.pending_watchlist_stamp_count(target_media.id, target_title_id, target_club_id);
      if awaiting_count = 0 then
        raise invalid_parameter_value using message = 'That title is not on Topmost Watchlist.';
      end if;
      return jsonb_build_object('created', 0, 'awaiting', awaiting_count, 'cleared', 0,
        'message', 'No active Priority Stamps needed a new request.');
    end if;
  else
    raise insufficient_privilege using message = 'Not permitted to request stamp removal here.';
  end if;

  for stamp_user, stamp_key in
    select s.user_id, min(s.work_key)
    from media_catalogue.watchlist_stamp_candidates(target_key, target_title_id, target_club_id) s
    where s.user_id <> actor
    group by s.user_id
  loop
    insert into public.watchlist_requests (
      request_type, requester_id, target_user_id, media_item_id, club_id, stamp_user_id, stamp_work_key
    ) values (
      'priority_stamp_removal', actor, stamp_user, target_media.id, target_club_id, stamp_user, stamp_key
    )
    on conflict (target_user_id, media_item_id, stamp_user_id, stamp_work_key)
      where request_type = 'priority_stamp_removal' and status = 'pending'
    do nothing
    returning id into req_id;

    if req_id is null then continue; end if;

    created_count := created_count + 1;
    if target_title_id is not null then
      insert into media_catalogue.watchlist_request_titles (request_id, title_id)
      values (req_id, target_title_id)
      on conflict (request_id) do nothing;
    end if;

    if not identity_active then
      perform media_catalogue.sync_legacy_reaction_mirror(stamp_user, 'priority', stamp_key, 'removal_requested');
    end if;
    update public.media_reactions
    set state = 'removal_requested', updated_at = stamp_now
    where user_id = stamp_user and kind = 'priority' and work_key = stamp_key
      and (
        not coalesce(media_catalogue.is_verified_title(target_title_id), false)
        or media_catalogue.legacy_mirror_matches_title(stamp_user, 'priority', stamp_key, target_title_id)
      );

    if identity_active and target_title_id is not null then
      update media_catalogue.title_reactions
      set state = 'removal_requested', updated_at = stamp_now
      where user_id = stamp_user and kind = 'priority' and title_id = target_title_id;
    end if;

    delete from public.media_interest i using public.media_items m
    where i.media_item_id = m.id and i.user_id = stamp_user
      and case when media_catalogue.is_verified_title(target_title_id)
        then media_catalogue.resolve_item_title_id(m) = target_title_id
        else public.media_reaction_work_key(m.type::text, m.title, m.year) = stamp_key
      end;
  end loop;

  awaiting_count := media_catalogue.pending_watchlist_stamp_count(target_media.id, target_title_id, target_club_id);

  return jsonb_build_object(
    'created', created_count,
    'awaiting', awaiting_count,
    'cleared', cleared_count,
    'message', case when created_count > 0 then 'Priority Stamp removal requested.' else 'No active Priority Stamps needed a new request.' end
  );
end;
$$;

create or replace function public.watchlist_request_actions(
  target_media_item_id uuid,
  target_club_id uuid default null,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  target_media public.media_items%rowtype;
  owner_id uuid;
  target_key text;
  target_title_id uuid;
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
  is_on_main_watchlist boolean;
  can_request boolean := false;
  active_stamps integer := 0;
  awaiting_count integer := 0;
  stamp_club_id uuid;
  move_opts jsonb := '[]'::jsonb;
begin
  if actor is null or not public.profile_is_active(actor) then
    return '{}'::jsonb;
  end if;
  select * into target_media from public.media_items where id = target_media_item_id and deleted_at is null;
  if not found or not public.media_social_item_is_visible(target_media) then
    return '{}'::jsonb;
  end if;

  select c.owner_id into owner_id from public.collections c where c.id = target_media.collection_id;
  target_title_id := case when identity_active then media_catalogue.resolve_item_title_id(target_media) end;
  target_key := public.media_reaction_work_key(target_media.type::text, target_media.title, target_media.year::integer);

  select exists (
    select 1 from public.shelf_media_items smi
    join public.shelves s on s.id = smi.shelf_id
    where smi.media_item_id = target_media.id and s.deleted_at is null and s.show_in_main_watchlist
  ) into is_on_main_watchlist;

  if target_media.type in ('film', 'television') then
    if owner_id = actor and not is_on_main_watchlist then
      can_request := true;
    elsif media_catalogue.can_manage_watchlist_club(target_club_id, owner_id) then
      can_request := public.club_work_is_topmost(target_club_id, target_key, target_title_id, identity_preview);
      stamp_club_id := target_club_id;
    end if;

    if can_request then
      select count(distinct s.user_id)::integer into active_stamps
      from media_catalogue.watchlist_stamp_candidates(target_key, target_title_id, stamp_club_id) s
      where s.user_id <> actor;
    end if;
    if can_request or stamp_club_id is not null then
      awaiting_count := media_catalogue.pending_watchlist_stamp_count(target_media.id, target_title_id, stamp_club_id);
    end if;
  end if;

  if media_catalogue.can_manage_watchlist_club(target_club_id, owner_id) then
    select coalesce(jsonb_agg(jsonb_build_object(
      'club_id', target_club_id,
      'target_user_id', c.owner_id,
      'target_name', p.display_name,
      'source_shelf_id', s.id,
      'source_shelf_name', s.name
    ) order by p.display_name, s.name), '[]'::jsonb) into move_opts
    from public.shelf_media_items smi
    join public.shelves s on s.id = smi.shelf_id
    join public.collections c on c.id = s.collection_id
    join public.profiles p on p.id = c.owner_id
    join public.club_memberships cm on cm.club_id = target_club_id and cm.user_id = c.owner_id
    where smi.media_item_id = target_media.id
      and s.deleted_at is null and s.show_in_main_watchlist and c.owner_id <> actor
      and public.can_view_shelf(s.id) and public.profile_is_active(c.owner_id);
  end if;

  return jsonb_build_object(
    'can_request_stamp_removal', can_request and active_stamps > 0,
    'active_stamps', active_stamps,
    'awaiting', awaiting_count,
    'cleared', 0,
    'move_options', move_opts
  );
end;
$$;

create or replace function public.list_watchlist_requests(identity_preview boolean default false)
returns jsonb language sql stable security definer set search_path = '' as $$
  with flags as materialized (
    select public.feature_available('canonical_titles', identity_preview) as catalogue_active
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', wr.id,
    'request_type', wr.request_type,
    'requester_id', wr.requester_id,
    'requester_name', p.display_name,
    'target_user_id', wr.target_user_id,
    'media_item_id', wr.media_item_id,
    'media_item_key', coalesce(m.legacy_id, m.id::text),
    'collection_id', m.collection_id,
    'media_type', m.type,
    'media_title', case when (select catalogue_active from flags)
      then coalesce(media_catalogue.resolve_descriptive_details(m)->>'title', m.title)
      else m.title end,
    'club_id', wr.club_id,
    'club_name', cl.name,
    'source_shelf_id', wr.source_shelf_id,
    'source_shelf_name', s.name,
    'status', wr.status,
    'created_at', wr.created_at
  ) order by wr.created_at), '[]'::jsonb)
  from public.watchlist_requests wr
  join public.profiles p on p.id = wr.requester_id
  join public.media_items m on m.id = wr.media_item_id
  left join public.clubs cl on cl.id = wr.club_id
  left join public.shelves s on s.id = wr.source_shelf_id
  where wr.target_user_id = auth.uid() and wr.status = 'pending'
    and public.profile_is_active(auth.uid()) and public.profile_is_active(wr.requester_id)
    and public.media_social_item_is_visible(m)
    and (wr.club_id is null or (
      exists (select 1 from public.club_memberships cm where cm.club_id = wr.club_id and cm.user_id = auth.uid())
      and exists (select 1 from public.club_memberships cm where cm.club_id = wr.club_id and cm.user_id = wr.requester_id)
    ))
    and (s.id is null or public.can_view_shelf(s.id));
$$;

create or replace function public.set_media_reaction(
  target_media_item_id uuid,
  reaction_kind text,
  reaction_enabled boolean,
  identity_preview boolean default false
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  target_item public.media_items%rowtype;
  target_key text;
  effective_details jsonb;
  target_title text;
  target_year integer;
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
  resolved_title_id uuid;
  txid xid8 := pg_current_xact_id();
  prior_active boolean := false;
  had_row boolean := false;
  stamp timestamptz := statement_timestamp();
  ev_id uuid;
  alias_keys text[] := array[]::text[];
begin
  if actor is null or not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  if reaction_kind not in ('like', 'priority') then
    raise invalid_parameter_value using message = 'Unsupported reaction kind.';
  end if;

  select * into target_item from public.media_items where id = target_media_item_id and deleted_at is null;
  if not found or not public.can_view_media_item(target_item.id) then
    raise insufficient_privilege using message = 'Visible media item required.';
  end if;
  if reaction_kind = 'priority' and target_item.type not in ('film', 'television') then
    raise invalid_parameter_value using message = 'Priority Stamps apply only to Film & TV.';
  end if;

  if not identity_active then
    target_key := public.media_reaction_work_key(target_item.type::text, target_item.title, target_item.year::integer);
    if reaction_enabled then
      insert into public.media_reactions (user_id, kind, work_key, media_type, media_title, media_year, state, updated_at)
      values (actor, reaction_kind, target_key, target_item.type::text, target_item.title, target_item.year::integer, 'active', now())
      on conflict (user_id, kind, work_key) do update set
        media_type = excluded.media_type,
        media_title = excluded.media_title,
        media_year = excluded.media_year,
        state = 'active',
        updated_at = now();
      insert into public.media_social_reaction_sources (user_id, kind, work_key, media_item_id)
      values (actor, reaction_kind, target_key, target_item.id)
      on conflict (user_id, kind, work_key) do update set media_item_id = excluded.media_item_id;
      perform media_catalogue.sync_legacy_reaction_mirror(actor, reaction_kind, target_key, 'active');
      if reaction_kind = 'priority' then
        update public.watchlist_requests set status = 'declined', final_response = 'keep_stamp', resolved_at = now(), updated_at = now()
        where request_type = 'priority_stamp_removal' and target_user_id = actor and stamp_work_key = target_key and status = 'pending';
      end if;
    else
      perform media_catalogue.sync_legacy_reaction_mirror(actor, reaction_kind, target_key, null,
        coalesce(media_catalogue.resolve_item_title_id(target_item), target_item.id));
      delete from public.media_reactions where user_id = actor and kind = reaction_kind and work_key = target_key;
      if reaction_kind = 'priority' then
        update public.watchlist_requests set status = 'accepted', final_response = 'clear_stamp', resolved_at = now(), updated_at = now()
        where request_type = 'priority_stamp_removal' and target_user_id = actor and stamp_work_key = target_key and status = 'pending';
      end if;
    end if;

    if reaction_kind = 'priority' then
      delete from public.media_interest i using public.media_items m
      where i.media_item_id = m.id and i.user_id = actor
        and public.media_reaction_work_key(m.type::text, m.title, m.year::integer) = target_key;
      if reaction_enabled then
        insert into public.media_interest (media_item_id, user_id)
        values (target_item.id, actor)
        on conflict do nothing;
      end if;
    end if;
    return;
  end if;

  -- Canonical identity path (dual-write to title_reactions + legacy tables).
  effective_details := media_catalogue.resolve_descriptive_details(target_item);
  target_title := coalesce(effective_details->>'title', target_item.title);
  target_year := case when jsonb_typeof(effective_details->'year') = 'number' then (effective_details->>'year')::integer end;
  target_key := public.media_reaction_work_key(target_item.type::text, target_title, target_year);
  resolved_title_id := media_catalogue.resolve_or_provisional_title_id(target_item);

  select true, (tr.state = 'active') into had_row, prior_active
  from media_catalogue.title_reactions tr
  where tr.user_id = actor and tr.kind = reaction_kind and tr.title_id = resolved_title_id
  for update;

  select coalesce(array_agg(distinct k), array[]::text[]) into alias_keys
  from (
    select target_key as k
    union all
    select public.media_reaction_work_key(target_item.type::text, target_item.title, target_item.year::integer)
    union all
    select tr.legacy_work_key from media_catalogue.title_reactions tr
    where tr.user_id = actor and tr.kind = reaction_kind and tr.title_id = resolved_title_id
      and tr.legacy_work_key is not null
    union all
    select public.media_reaction_work_key(m.type::text, m.title, m.year::integer)
    from media_catalogue.item_map im
    join public.media_items m on m.id = im.item_id
    where im.title_id = resolved_title_id
  ) keys
  where k is not null;

  insert into media_catalogue.reaction_sync_context (transaction_id, user_id, kind, work_key)
  select txid, actor, reaction_kind, unnest(alias_keys)
  on conflict do nothing;

  if reaction_enabled then
    insert into media_catalogue.title_reactions (
      user_id, kind, title_id, state, source_media_item_id, legacy_work_key, created_at, updated_at
    ) values (
      actor, reaction_kind, resolved_title_id, 'active', target_item.id, target_key, stamp, stamp
    )
    on conflict (user_id, kind, title_id) do update set
      state = 'active',
      source_media_item_id = excluded.source_media_item_id,
      legacy_work_key = excluded.legacy_work_key,
      updated_at = stamp;

    insert into public.media_reactions (user_id, kind, work_key, media_type, media_title, media_year, state, updated_at)
    values (actor, reaction_kind, target_key, target_item.type::text, target_title, target_year, 'active', stamp)
    on conflict (user_id, kind, work_key) do update set
      media_type = excluded.media_type,
      media_title = excluded.media_title,
      media_year = excluded.media_year,
      state = 'active',
      updated_at = stamp;

    insert into public.media_social_reaction_sources (user_id, kind, work_key, media_item_id)
    values (actor, reaction_kind, target_key, target_item.id)
    on conflict (user_id, kind, work_key) do update set media_item_id = excluded.media_item_id;

    if reaction_kind = 'priority' then
      update public.watchlist_requests wr
      set status = 'declined', final_response = 'keep_stamp', resolved_at = stamp, updated_at = stamp
      where wr.request_type = 'priority_stamp_removal'
        and wr.target_user_id = actor
        and wr.status = 'pending'
        and (
          wr.stamp_work_key = any(alias_keys)
          or exists (
            select 1 from media_catalogue.watchlist_request_titles wrt
            where wrt.request_id = wr.id and wrt.title_id = resolved_title_id
          )
        );
    end if;
  else
    delete from media_catalogue.title_reactions
    where user_id = actor and kind = reaction_kind and title_id = resolved_title_id;

    delete from public.media_reactions mr
    where mr.user_id = actor and mr.kind = reaction_kind
      and case when media_catalogue.is_verified_title(resolved_title_id)
        then media_catalogue.legacy_mirror_matches_title(actor, reaction_kind, mr.work_key, resolved_title_id)
        else mr.work_key = target_key and not exists (
          select 1 from public.media_social_reaction_sources s
          join public.media_items m on m.id = s.media_item_id
          where (s.user_id, s.kind, s.work_key) = (mr.user_id, mr.kind, mr.work_key)
            and media_catalogue.is_verified_title(media_catalogue.resolve_item_title_id(m))
        )
      end;

    if reaction_kind = 'priority' then
      update public.watchlist_requests wr
      set status = 'accepted', final_response = 'clear_stamp', resolved_at = stamp, updated_at = stamp
      where wr.request_type = 'priority_stamp_removal'
        and wr.target_user_id = actor
        and wr.status = 'pending'
        and (
          wr.stamp_work_key = any(alias_keys)
          or exists (
            select 1 from media_catalogue.watchlist_request_titles wrt
            where wrt.request_id = wr.id and wrt.title_id = resolved_title_id
          )
        );
    end if;
  end if;

  if reaction_kind = 'priority' then
    delete from public.media_interest i using public.media_items m
    where i.media_item_id = m.id and i.user_id = actor
      and (
        public.media_reaction_work_key(m.type::text, m.title, m.year::integer) = any(alias_keys)
        or exists (
          select 1 from media_catalogue.item_map im
          where im.item_id = m.id and im.title_id = resolved_title_id
        )
      );
    if reaction_enabled then
      insert into public.media_interest (media_item_id, user_id)
      values (target_item.id, actor)
      on conflict do nothing;
    end if;
  end if;

  delete from media_catalogue.reaction_sync_context
  where transaction_id = txid and user_id = actor and kind = reaction_kind and work_key = any(alias_keys);

  -- Emit exactly one activity event when reaction presence actually toggles.
  if stamp >= public.media_activity_starts_at() and (
    (reaction_enabled and not coalesce(had_row, false))
    or (not reaction_enabled and coalesce(had_row, false))
  ) then
    insert into public.media_activity_events (
      actor_id, activity_type, media_type, work_key, work_snapshot, occurred_on, recorded_at
    ) values (
      actor,
      case when reaction_kind = 'like' then 'love' else 'priority' end
        || case when reaction_enabled then '_added' else '_removed' end,
      target_item.type::text, target_key,
      jsonb_strip_nulls(jsonb_build_object('title', target_title, 'year', target_year)),
      (stamp at time zone 'Australia/Sydney')::date, stamp
    )
    returning id into ev_id;
    if ev_id is not null and resolved_title_id is not null then
      insert into media_catalogue.activity_event_titles (event_id, title_id)
      values (ev_id, resolved_title_id)
      on conflict (event_id) do nothing;
    end if;
  end if;
end;
$$;

create or replace function public.request_watched_item_move(
  target_club_id uuid,
  target_media_item_id uuid,
  target_source_shelf_id uuid
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  target_user uuid;
  target_name text;
  shelf_name text;
  req_id uuid;
  target_item public.media_items%rowtype;
  resolved_title uuid;
begin
  if not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  if not exists (select 1 from public.clubs where id = target_club_id and owner_id = actor) then
    raise insufficient_privilege using message = 'Only the Club owner can request moving a watched item.';
  end if;

  select c.owner_id, p.display_name, s.name
  into target_user, target_name, shelf_name
  from public.shelf_media_items smi
  join public.shelves s on s.id = smi.shelf_id
  join public.collections c on c.id = s.collection_id
  join public.profiles p on p.id = c.owner_id
  join public.media_items m on m.id = smi.media_item_id
  join public.club_memberships cm on cm.club_id = target_club_id and cm.user_id = c.owner_id
  where smi.shelf_id = target_source_shelf_id
    and smi.media_item_id = target_media_item_id
    and s.deleted_at is null and s.show_in_main_watchlist
    and c.owner_id <> actor and m.collection_id = c.id
    and media_catalogue.can_manage_watchlist_club(target_club_id, c.owner_id)
    and public.media_social_item_is_visible(m) and public.can_view_shelf(s.id);

  if not found then
    raise invalid_parameter_value using message = 'That item is not on an eligible member watchlist.';
  end if;

  select * into target_item from public.media_items where id = target_media_item_id;

  insert into public.watchlist_requests (
    request_type, requester_id, target_user_id, media_item_id, club_id, source_shelf_id
  ) values (
    'move_watched_item', actor, target_user, target_media_item_id, target_club_id, target_source_shelf_id
  )
  on conflict (club_id, target_user_id, media_item_id, source_shelf_id)
    where request_type = 'move_watched_item' and status = 'pending'
  do update set updated_at = now()
  returning id into req_id;

  resolved_title := media_catalogue.resolve_item_title_id(target_item);
  if req_id is not null and resolved_title is not null then
    insert into media_catalogue.watchlist_request_titles (request_id, title_id)
    values (req_id, resolved_title)
    on conflict (request_id) do nothing;
  end if;

  return jsonb_build_object('id', req_id, 'target_name', target_name, 'source_shelf_name', shelf_name);
end;
$$;

create or replace function public.respond_watchlist_request(
  target_request_id uuid,
  response text,
  destination_shelf_id uuid default null,
  identity_preview boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  wr public.watchlist_requests%rowtype;
  target_media public.media_items%rowtype;
  destination public.shelves%rowtype;
  next_position numeric(12,6);
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
  req_title_id uuid;
  txid xid8 := pg_current_xact_id();
  stamp_now timestamptz := statement_timestamp();
begin
  if not public.profile_is_active(auth.uid()) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  select * into wr from public.watchlist_requests
  where id = target_request_id and target_user_id = auth.uid() and status = 'pending'
  for update;
  if not found then raise exception 'Pending request not found'; end if;
  select * into target_media from public.media_items where id = wr.media_item_id and deleted_at is null;
  if not found or not public.media_social_item_is_visible(target_media) then
    raise insufficient_privilege using message = 'Visible active media item required.';
  end if;
  if wr.club_id is not null and not exists (
    select 1 from public.club_memberships mine
    join public.club_memberships theirs using (club_id)
    join public.clubs cl on cl.id = mine.club_id and cl.owner_id = theirs.user_id
    where mine.club_id = wr.club_id and mine.user_id = auth.uid() and theirs.user_id = wr.requester_id
      and public.profile_is_active(theirs.user_id)
  ) then
    raise insufficient_privilege using message = 'Club participation is required.';
  end if;

  select wrt.title_id into req_title_id
  from media_catalogue.watchlist_request_titles wrt
  where wrt.request_id = wr.id;
  if req_title_id is null and identity_active then
    req_title_id := media_catalogue.resolve_item_title_id(target_media);
  end if;

  if wr.request_type = 'priority_stamp_removal' then
    if response = 'keep_stamp' then
      if not identity_active then
        perform media_catalogue.sync_legacy_reaction_mirror(auth.uid(), 'priority', wr.stamp_work_key, 'active');
      end if;
      update public.media_reactions set state = 'active', updated_at = stamp_now
      where user_id = auth.uid() and kind = 'priority' and work_key = wr.stamp_work_key
        and (not identity_active or not coalesce(media_catalogue.is_verified_title(req_title_id), false)
          or media_catalogue.legacy_mirror_matches_title(auth.uid(), 'priority', wr.stamp_work_key, req_title_id));
      if identity_active and req_title_id is not null then
        update media_catalogue.title_reactions set state = 'active', updated_at = stamp_now
        where user_id = auth.uid() and kind = 'priority' and title_id = req_title_id;
      end if;
      insert into public.media_interest(media_item_id, user_id)
      values(wr.media_item_id, auth.uid()) on conflict do nothing;
      update public.watchlist_requests r set status = 'declined', final_response = response,
        resolved_at = stamp_now, updated_at = stamp_now
      where r.request_type = 'priority_stamp_removal' and r.target_user_id = auth.uid()
        and r.status = 'pending'
        and case when identity_active and media_catalogue.is_verified_title(req_title_id)
          then exists (
            select 1 from media_catalogue.watchlist_request_titles t where t.request_id = r.id and t.title_id = req_title_id
          ) or r.id = wr.id
          else r.stamp_work_key = wr.stamp_work_key
        end;
    elsif response = 'clear_stamp' then
      if not identity_active then
        perform media_catalogue.sync_legacy_reaction_mirror(auth.uid(), 'priority', wr.stamp_work_key, null);
      end if;
      insert into media_catalogue.reaction_sync_context (transaction_id, user_id, kind, work_key)
      select txid, auth.uid(), 'priority', mr.work_key
      from public.media_reactions mr
      where mr.user_id = auth.uid() and mr.kind = 'priority'
        and case when identity_active and media_catalogue.is_verified_title(req_title_id)
          then media_catalogue.legacy_mirror_matches_title(auth.uid(), 'priority', mr.work_key, req_title_id)
          else mr.work_key = wr.stamp_work_key
        end
      on conflict do nothing;

      delete from public.media_reactions mr
      where mr.user_id = auth.uid() and mr.kind = 'priority'
        and case when identity_active and media_catalogue.is_verified_title(req_title_id)
          then media_catalogue.legacy_mirror_matches_title(auth.uid(), 'priority', mr.work_key, req_title_id)
          else mr.work_key = wr.stamp_work_key
        end;

      delete from media_catalogue.reaction_sync_context where transaction_id = txid and user_id = auth.uid() and kind = 'priority';

      if identity_active and req_title_id is not null then
        delete from media_catalogue.title_reactions
        where user_id = auth.uid() and kind = 'priority' and title_id = req_title_id;
      end if;

      delete from public.media_interest i using public.media_items m
      where i.media_item_id = m.id and i.user_id = auth.uid()
        and case when identity_active and media_catalogue.is_verified_title(req_title_id)
          then media_catalogue.resolve_item_title_id(m) = req_title_id
          else public.media_reaction_work_key(m.type::text, m.title, m.year) = wr.stamp_work_key
        end;

      update public.watchlist_requests r set status = 'accepted', final_response = response,
        resolved_at = stamp_now, updated_at = stamp_now
      where r.request_type = 'priority_stamp_removal' and r.target_user_id = auth.uid()
        and r.status = 'pending'
        and case when identity_active and media_catalogue.is_verified_title(req_title_id)
          then exists (
            select 1 from media_catalogue.watchlist_request_titles t where t.request_id = r.id and t.title_id = req_title_id
          ) or r.id = wr.id
          else r.stamp_work_key = wr.stamp_work_key
        end;
    else raise exception 'Unsupported Priority Stamp response'; end if;
  else
    if response = 'not_now' then
      return jsonb_build_object('status', 'pending');
    elsif response = 'keep_in_watchlist' then
      update public.watchlist_requests set status = 'declined', final_response = response,
        resolved_at = stamp_now, updated_at = stamp_now where id = wr.id;
    elsif response = 'move_to_shelf' then
      select s.* into destination from public.shelves s
      join public.collections c on c.id = s.collection_id
      where s.id = destination_shelf_id and c.owner_id = auth.uid()
        and s.deleted_at is null and not s.show_in_main_watchlist
        and s.section = case target_media.type
          when 'film' then 'screen'::public.media_section
          when 'television' then 'screen'::public.media_section
          when 'book' then 'book'::public.media_section
          else 'game'::public.media_section end;
      if not found then raise exception 'Choose a non-watchlist shelf in your collection'; end if;
      if not exists (
        select 1 from public.shelf_media_items smi join public.shelves s on s.id = smi.shelf_id
        join public.collections c on c.id = s.collection_id
        where smi.shelf_id = wr.source_shelf_id and smi.media_item_id = wr.media_item_id
          and s.show_in_main_watchlist and c.owner_id = auth.uid()
      ) then raise exception 'The requested source shelf membership no longer exists'; end if;
      select coalesce(max(position), 0) + 1000 into next_position
      from public.shelf_media_items where shelf_id = destination.id;
      insert into public.shelf_media_items(shelf_id, media_item_id, position)
      values(destination.id, wr.media_item_id, next_position)
      on conflict (shelf_id, media_item_id) do nothing;
      delete from public.shelf_media_items
      where shelf_id = wr.source_shelf_id and media_item_id = wr.media_item_id;
      if not found then raise exception 'The source shelf membership could not be moved'; end if;
      perform public.append_media_activity(
        'media_shelf_moved', stamp_now, target_media, null, destination.id, destination.library_id,
        jsonb_build_object('shelf_id', wr.source_shelf_id),
        jsonb_build_object('shelf_id', destination.id, 'library_id', destination.library_id)
      );
      update public.watchlist_requests set status = 'accepted', final_response = response,
        resolved_at = stamp_now, updated_at = stamp_now where id = wr.id;
    else raise exception 'Unsupported watched-item response'; end if;
  end if;
  return jsonb_build_object('status', (select status from public.watchlist_requests where id = wr.id));
end;
$$;

-- The invoker view and directory RLS evaluate this visibility predicate as the reader.
create or replace function public.can_view_profile(target_profile_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.profile_is_active(target_profile_id) and (
    public.is_kit_profile(target_profile_id)
    or (public.profile_is_active(auth.uid()) and (
      public.is_admin() or target_profile_id = auth.uid()
      or public.shares_club_with(target_profile_id) or public.are_friends(target_profile_id)
    ))
  );
$$;

grant execute on function public.can_view_profile(uuid) to anon, authenticated;

notify pgrst, 'reload schema';
