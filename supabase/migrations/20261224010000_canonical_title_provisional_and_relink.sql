-- Forward migration: provisional Social and rating fallback, verified-only
-- canonical_title_id emission, audited provisional-to-verified relink helpers,
-- and covering indexes for media_catalogue foreign keys.
--
-- Never mutates public.media_items schema or wrapped_history-journaled tables.
-- Keeps canonical_titles and canonical_identity reversible (permanently_live = false).

-- 1. Allow 'relink' audit entries in media_catalogue.version_history.
alter table media_catalogue.version_history
  drop constraint if exists version_history_action_check;

alter table media_catalogue.version_history
  add constraint version_history_action_check check (
    action in (
      'owner_edit',
      'owner_reset_field',
      'owner_reset_version',
      'import_replace',
      'import_create',
      'enrichment_owner',
      'legacy_sync',
      'relink'
    )
  );

-- 2. Add covering indexes for media_catalogue foreign keys flagged by advisors.
create index if not exists reviewed_links_title_id_idx
  on media_catalogue.reviewed_links (title_id);

create index if not exists title_identities_title_media_type_idx
  on media_catalogue.title_identities (title_id, media_type);

create index if not exists user_media_titles_title_id_idx
  on media_catalogue.user_media_titles (title_id);

create index if not exists version_history_title_id_idx
  on media_catalogue.version_history (title_id);

-- 3. Emit canonical_title_id only for verified canonical titles so provisional
--    shadow IDs never break client-side grouping or expose dead admin controls.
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
    'runtime', case when jsonb_typeof(details->'runtime') = 'number' then (details->>'runtime')::integer end,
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

-- 4. Keep strict verified-vs-verified isolation in load_media_social while
--    allowing provisional/unmapped items to fall back to media_social_match_rank.
--    Because media_social_match_rank requires matching non-null years for films,
--    TV, and games, yearless provisional entries ("Untitled Mystery") remain isolated.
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

  -- Canonical identity path: strict verified-vs-verified identity, provisional
  -- legacy fallback via media_social_match_rank (yearless entries stay isolated).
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
      select tr.user_id, tr.kind
      from media_catalogue.title_reactions tr
      join people p on p.id = tr.user_id
      left join public.media_items src on src.id = tr.source_media_item_id
      where tr.state = 'active'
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
          or (src.id is not null and public.media_social_item_is_visible(src))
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
      where r.state = 'active' and r.media_type = target.type::text
        and not exists (
          select 1 from media_catalogue.title_reactions tr
          where tr.user_id = r.user_id and tr.kind = r.kind
            and (
              tr.legacy_work_key = r.work_key
              or (sim.title_id is not null and tr.title_id = sim.title_id)
            )
        )
        and (
          (s.user_id is not null and src.id is not null and public.media_social_item_is_visible(src) and (
            (target_title_id is not null and sim.title_id = target_title_id)
            or (
              (not target_is_verified or sim.title_id is null or not media_catalogue.is_verified_title(sim.title_id))
              and public.media_social_match_rank(target, src) > 0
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

revoke all on function public.load_media_social(uuid, boolean) from public, anon;
grant execute on function public.load_media_social(uuid, boolean) to authenticated;

-- 5. Sync same-owner provisional duplicate star ratings by legacy work key
--    without colliding with verified canonical titles, emitting one activity event.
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

  if not target_is_verified then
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
      and m.year is not distinct from anchor_item.year
      and public.media_reaction_work_key(m.type::text, m.title, m.year::integer) = target_key
      and (mt.id is null or mt.provisional_item_id is not null);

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

-- 6. Audited operator helper to relink reviewed provisional items to verified
--    canonical titles without touching public.media_items or wrapped_history.
create or replace function media_catalogue.relink_reviewed_provisional_items(
  target_item_ids uuid[] default null
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  grp record;
  target_mt media_catalogue.media_titles%rowtype;
  target_umt media_catalogue.user_media_titles%rowtype;
  has_target_umt boolean;
  prior_overrides jsonb;
  next_overrides jsonb;
  desired_agreed jsonb;
  disputed_fields text[];
  field_name text;
  distinct_vals jsonb;
  distinct_ratings text[];
  single_rating numeric;
  next_rating numeric;
  next_rating_status text;
  prior_snapshots jsonb;
  relinked_item_ids uuid[];
  old_title_ids uuid[];
  first_item_id uuid;
  old_id uuid;
  total_relinked integer := 0;
  total_merged_versions integer := 0;
  total_meta_conflicts integer := 0;
  total_rating_conflicts integer := 0;
  total_migrated_reactions integer := 0;
  total_migrated_activity integer := 0;
  total_removed_provisionals integer := 0;
  affected_rows integer;
begin
  perform pg_advisory_xact_lock(244, 2);

  for grp in
    select
      im.user_id,
      r.title_id as target_title_id,
      array_agg(im.item_id order by im.item_id) as item_ids,
      array_agg(distinct im.title_id order by im.title_id) as old_ids
    from media_catalogue.reviewed_links r
    join media_catalogue.item_map im on im.item_id = r.item_id
    join media_catalogue.media_titles old_mt
      on old_mt.id = im.title_id and old_mt.provisional_item_id = im.item_id
    join media_catalogue.media_titles t_mt
      on t_mt.id = r.title_id and t_mt.provisional_item_id is null
    join public.media_items m
      on m.id = r.item_id and m.type = t_mt.media_type
    join media_catalogue.legacy_evidence le
      on le.item_id = r.item_id and le.identity_evidence = r.expected_evidence
    where target_item_ids is null or r.item_id = any(target_item_ids)
    group by im.user_id, r.title_id
    order by im.user_id, r.title_id
  loop
    relinked_item_ids := grp.item_ids;
    old_title_ids := grp.old_ids;
    first_item_id := relinked_item_ids[1];

    select * into strict target_mt
    from media_catalogue.media_titles
    where id = grp.target_title_id
    for update;

    select * into target_umt
    from media_catalogue.user_media_titles
    where user_id = grp.user_id and title_id = grp.target_title_id
    for update;
    has_target_umt := found;
    prior_overrides := case when has_target_umt then target_umt.metadata_overrides else '{}'::jsonb end;

    -- Lock affected provisional mappings and versions before computing snapshots.
    perform 1
    from media_catalogue.item_map
    where item_id = any(relinked_item_ids)
    order by item_id
    for update;

    perform 1
    from media_catalogue.user_media_titles
    where user_id = grp.user_id and title_id = any(old_title_ids)
    order by title_id
    for update;

    select coalesce(jsonb_agg(
      jsonb_build_object(
        'item_id', im.item_id,
        'old_title_id', im.title_id,
        'legacy_details', im.legacy_details,
        'legacy_star_rating', im.legacy_star_rating,
        'current_star_rating', m.star_rating,
        'review_evidence', r.evidence_ref
      ) order by im.item_id
    ), '[]'::jsonb)
    into prior_snapshots
    from media_catalogue.item_map im
    join media_catalogue.reviewed_links r on r.item_id = im.item_id
    join public.media_items m on m.id = im.item_id
    where im.item_id = any(relinked_item_ids);

    if has_target_umt and target_umt.managed_by_app then
      next_overrides := target_umt.metadata_overrides;
      next_rating := target_umt.star_rating;
      next_rating_status := target_umt.rating_status;

      if target_umt.rating_status = 'unrated' then
        select array_agg(distinct coalesce(m.star_rating::text, '__NULL__'))
        into distinct_ratings
        from public.media_items m
        where m.id = any(relinked_item_ids);

        if coalesce(array_length(distinct_ratings, 1), 0) = 1 and distinct_ratings[1] <> '__NULL__' then
          next_rating := distinct_ratings[1]::numeric;
          next_rating_status := 'consistent';
        end if;
      end if;

      update media_catalogue.user_media_titles
      set star_rating = next_rating,
          rating_status = next_rating_status,
          updated_at = statement_timestamp()
      where user_id = grp.user_id and title_id = grp.target_title_id
        and (star_rating is distinct from next_rating or rating_status is distinct from next_rating_status);
    else
      desired_agreed := '{}'::jsonb;
      disputed_fields := array[]::text[];

      foreach field_name in array media_catalogue.descriptive_field_names() loop
        with combined_items as (
          select
            case
              when has_target_umt and target_umt.metadata_overrides ? field_name then target_umt.metadata_overrides -> field_name
              when im.legacy_details ? field_name then im.legacy_details -> field_name
              when field_name = 'genres' then '[]'::jsonb
              else 'null'::jsonb
            end as val
          from media_catalogue.item_map im
          where im.user_id = grp.user_id and im.title_id = grp.target_title_id
          union all
          select
            case
              when old_umt.managed_by_app and old_umt.metadata_overrides ? field_name then old_umt.metadata_overrides -> field_name
              when im.legacy_details ? field_name then im.legacy_details -> field_name
              when field_name = 'genres' then '[]'::jsonb
              else 'null'::jsonb
            end as val
          from media_catalogue.item_map im
          left join media_catalogue.user_media_titles old_umt
            on old_umt.user_id = im.user_id and old_umt.title_id = im.title_id
          where im.item_id = any(relinked_item_ids)
        )
        select coalesce(jsonb_agg(distinct val), '[]'::jsonb)
        into distinct_vals
        from combined_items;

        if jsonb_array_length(distinct_vals) = 1 then
          desired_agreed := desired_agreed || jsonb_build_object(field_name, distinct_vals -> 0);
        elsif jsonb_array_length(distinct_vals) > 1 then
          disputed_fields := array_append(disputed_fields, field_name);
        end if;
      end loop;

      next_overrides := '{}'::jsonb;
      if desired_agreed <> '{}'::jsonb then
        select coalesce(jsonb_object_agg(entry.key, entry.value), '{}'::jsonb)
        into next_overrides
        from jsonb_each(media_catalogue.minimal_overrides_for_defaults(desired_agreed, target_mt.defaults)) as entry(key, value)
        where desired_agreed ? entry.key;
      end if;

      with combined_ratings as (
        select m.star_rating
        from media_catalogue.item_map im
        join public.media_items m on m.id = im.item_id
        where im.user_id = grp.user_id and im.title_id = grp.target_title_id
        union all
        select m.star_rating
        from public.media_items m
        where m.id = any(relinked_item_ids)
      )
      select array_agg(distinct coalesce(star_rating::text, '__NULL__'))
      into distinct_ratings
      from combined_ratings;

      if coalesce(array_length(distinct_ratings, 1), 0) = 0
        or (array_length(distinct_ratings, 1) = 1 and distinct_ratings[1] = '__NULL__') then
        next_rating := null;
        next_rating_status := 'unrated';
      elsif array_length(distinct_ratings, 1) = 1 then
        single_rating := distinct_ratings[1]::numeric;
        next_rating := single_rating;
        next_rating_status := 'consistent';
      else
        next_rating := null;
        next_rating_status := 'conflict';
      end if;

      insert into media_catalogue.user_media_titles (
        user_id, title_id, metadata_overrides, star_rating, rating_status, managed_by_app, updated_at
      ) values (
        grp.user_id, grp.target_title_id, next_overrides, next_rating, next_rating_status, false, statement_timestamp()
      )
      on conflict (user_id, title_id) do update set
        metadata_overrides = excluded.metadata_overrides,
        star_rating = excluded.star_rating,
        rating_status = excluded.rating_status,
        updated_at = statement_timestamp();
    end if;

    -- Now that user_media_titles(user_id, target_title_id) exists, relink item_map rows.
    update media_catalogue.item_map im
    set title_id = grp.target_title_id,
        review_evidence = jsonb_build_object(
          'evidence_ref', r.evidence_ref,
          'relinked_from', im.title_id,
          'relinked_at', statement_timestamp()
        )
    from media_catalogue.reviewed_links r
    where im.item_id = r.item_id
      and im.item_id = any(relinked_item_ids);
    get diagnostics affected_rows = row_count;
    total_relinked := total_relinked + affected_rows;
    total_merged_versions := total_merged_versions + 1;

    -- Record metadata/rating disagreements for private review when not already managed.
    if not (has_target_umt and target_umt.managed_by_app) then
      if coalesce(array_length(disputed_fields, 1), 0) > 0 then
        insert into media_catalogue.reconciliation_conflicts (item_id, kind, evidence, recorded_at, resolved_fields, resolved_at)
        select item_id, 'metadata_disagreement',
          jsonb_build_object('fields', disputed_fields, 'title_id', grp.target_title_id),
          statement_timestamp(), null, null
        from media_catalogue.item_map
        where user_id = grp.user_id and title_id = grp.target_title_id
        on conflict (item_id, kind) do update set
          evidence = excluded.evidence,
          resolved_fields = null,
          resolved_at = null;
        get diagnostics affected_rows = row_count;
        total_meta_conflicts := total_meta_conflicts + affected_rows;
      end if;

      if next_rating_status = 'conflict' then
        insert into media_catalogue.reconciliation_conflicts (item_id, kind, evidence, recorded_at, resolved_fields, resolved_at)
        select item_id, 'rating_disagreement',
          jsonb_build_object('ratings', distinct_ratings, 'title_id', grp.target_title_id),
          statement_timestamp(), null, null
        from media_catalogue.item_map
        where user_id = grp.user_id and title_id = grp.target_title_id
        on conflict (item_id, kind) do update set
          evidence = excluded.evidence,
          resolved_fields = null,
          resolved_at = null;
        get diagnostics affected_rows = row_count;
        total_rating_conflicts := total_rating_conflicts + affected_rows;
      end if;
    end if;

    insert into media_catalogue.version_history (
      user_id, title_id, actor_id, action, source_item_id, prior_overrides, next_overrides, prior_entry_snapshots
    ) values (
      grp.user_id, grp.target_title_id, null, 'relink', first_item_id, prior_overrides, next_overrides, prior_snapshots
    );

    -- Migrate consumer link tables from the former provisional title IDs.
    foreach old_id in array old_title_ids loop
      if old_id = grp.target_title_id then
        continue;
      end if;

      insert into media_catalogue.title_reactions (
        user_id, kind, title_id, state, source_media_item_id, legacy_work_key, created_at, updated_at
      )
      select
        tr.user_id, tr.kind, grp.target_title_id, tr.state,
        tr.source_media_item_id, tr.legacy_work_key, tr.created_at, tr.updated_at
      from media_catalogue.title_reactions tr
      where tr.title_id = old_id
      on conflict (user_id, kind, title_id) do update set
        state = case
          when title_reactions.state = 'active' or excluded.state = 'active' then 'active'
          else excluded.state
        end,
        source_media_item_id = coalesce(title_reactions.source_media_item_id, excluded.source_media_item_id),
        updated_at = greatest(title_reactions.updated_at, excluded.updated_at);
      get diagnostics affected_rows = row_count;
      total_migrated_reactions := total_migrated_reactions + affected_rows;

      delete from media_catalogue.title_reactions where title_id = old_id;

      update media_catalogue.title_favourites
      set title_id = grp.target_title_id
      where title_id = old_id;

      update media_catalogue.watchlist_request_titles
      set title_id = grp.target_title_id
      where title_id = old_id;

      update media_catalogue.activity_event_titles
      set title_id = grp.target_title_id
      where title_id = old_id;
      get diagnostics affected_rows = row_count;
      total_migrated_activity := total_migrated_activity + affected_rows;
    end loop;

    update media_catalogue.reconciliation_conflicts
    set resolved_at = statement_timestamp()
    where item_id = any(relinked_item_ids)
      and kind = 'unresolved_identity'
      and resolved_at is null;

    -- Clean up orphaned provisional user versions and provisional media_titles.
    foreach old_id in array old_title_ids loop
      if old_id = grp.target_title_id then
        continue;
      end if;

      delete from media_catalogue.user_media_titles umt
      where umt.title_id = old_id
        and not exists (
          select 1 from media_catalogue.item_map im
          where im.user_id = umt.user_id and im.title_id = umt.title_id
        );

      delete from media_catalogue.media_titles mt
      where mt.id = old_id
        and mt.provisional_item_id is not null
        and not exists (select 1 from media_catalogue.item_map where title_id = old_id)
        and not exists (select 1 from media_catalogue.user_media_titles where title_id = old_id)
        and not exists (select 1 from media_catalogue.title_identities where title_id = old_id)
        and not exists (select 1 from media_catalogue.title_reactions where title_id = old_id)
        and not exists (select 1 from media_catalogue.title_favourites where title_id = old_id)
        and not exists (select 1 from media_catalogue.watchlist_request_titles where title_id = old_id)
        and not exists (select 1 from media_catalogue.activity_event_titles where title_id = old_id)
        and not exists (select 1 from media_catalogue.version_history where title_id = old_id)
        and not exists (select 1 from media_catalogue.title_revisions where title_id = old_id)
        and not exists (select 1 from media_catalogue.seasonal_title_metadata where title_id = old_id)
        and not exists (select 1 from media_catalogue.home_shelf_title_overrides where title_id = old_id)
        and not exists (select 1 from media_catalogue.reviewed_links where title_id = old_id);
      get diagnostics affected_rows = row_count;
      total_removed_provisionals := total_removed_provisionals + affected_rows;
    end loop;
  end loop;

  return jsonb_build_object(
    'relinked_items', total_relinked,
    'merged_versions', total_merged_versions,
    'metadata_conflicts', total_meta_conflicts,
    'rating_conflicts', total_rating_conflicts,
    'migrated_reactions', total_migrated_reactions,
    'migrated_activity_links', total_migrated_activity,
    'removed_provisional_titles', total_removed_provisionals
  );
end;
$$;

revoke all on all functions in schema media_catalogue from public, anon, authenticated, service_role;

-- 7. Service-role-only RPC invoked by refresh-shelf-matches after registering
--    an authoritative TMDB canonical title to stage and relink matching provisional items.
create or replace function public.relink_provider_provisional_items(
  kind public.media_type,
  provider_name text,
  provider_work_id text,
  target_title_id uuid,
  target_work_key text default null,
  evidence_reference text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  matched_ids uuid[] := array[]::uuid[];
begin
  if media_catalogue.valid_provider_key(kind, provider_name, provider_work_id) is not true
    or target_title_id is null
    or nullif(btrim(evidence_reference), '') is null
  then
    raise invalid_parameter_value using message = 'A valid typed provider work key, target title ID and evidence reference are required.';
  end if;

  if not exists (
    select 1
    from media_catalogue.title_identities ti
    join media_catalogue.media_titles mt on mt.id = ti.title_id
    where ti.media_type = kind
      and ti.provider = provider_name
      and ti.work_id = provider_work_id
      and ti.title_id = target_title_id
      and mt.provisional_item_id is null
  ) then
    raise invalid_parameter_value using message = 'Verified canonical title identity mismatch.';
  end if;

  select coalesce(array_agg(m.id order by m.id), array[]::uuid[])
  into matched_ids
  from public.media_items m
  join media_catalogue.item_map im on im.item_id = m.id
  join media_catalogue.media_titles old_mt
    on old_mt.id = im.title_id and old_mt.provisional_item_id = m.id
  join media_catalogue.legacy_evidence le on le.item_id = m.id
  where m.type = kind
    and (
      public.media_social_provider_ids(m.type::text, m.external_ids)->>provider_name = provider_work_id
      or (
        provider_name = 'tmdb'
        and target_work_key is not null
        and public.media_social_provider_ids(m.type::text, m.external_ids)->>'tmdb' is null
        and m.year is not null
        and 'title:' || md5(concat_ws(
          '|',
          m.type,
          lower(regexp_replace(btrim(replace(replace(m.title, '’', chr(39)), '‘', chr(39))), '\s+', ' ', 'g')),
          m.year
        )) = target_work_key
        and coalesce(jsonb_array_length(le.work_claims), 0) = 0
      )
    );

  if coalesce(array_length(matched_ids, 1), 0) = 0 then
    return jsonb_build_object(
      'relinked_items', 0,
      'merged_versions', 0,
      'metadata_conflicts', 0,
      'rating_conflicts', 0,
      'migrated_reactions', 0,
      'migrated_activity_links', 0,
      'removed_provisional_titles', 0
    );
  end if;

  insert into media_catalogue.reviewed_links (item_id, title_id, expected_evidence, evidence_ref)
  select le.item_id, target_title_id, le.identity_evidence, btrim(evidence_reference)
  from media_catalogue.legacy_evidence le
  where le.item_id = any(matched_ids)
  on conflict (item_id) do nothing;

  return media_catalogue.relink_reviewed_provisional_items(matched_ids);
end;
$$;

revoke all on function public.relink_provider_provisional_items(public.media_type, text, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.relink_provider_provisional_items(public.media_type, text, text, uuid, text, text) to service_role;
