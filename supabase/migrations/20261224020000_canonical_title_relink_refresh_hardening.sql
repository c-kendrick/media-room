-- Forward migration: harden audited relinking, club-scoped provider relinking,
-- canonical seasonal sync for title/year candidates, provisional rating and
-- Social isolation, and public_profiles security_invoker compliance.
--
-- Never mutates public.media_items schema or wrapped_history-journaled tables.
-- Keeps canonical_titles and canonical_identity reversible (permanently_live = false).

-- 1. Helper: internal normalized title & creator helpers for strict matching.
create or replace function media_catalogue.normalize_match_text(input_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(
    lower(regexp_replace(
      btrim(replace(replace(coalesce(input_text, ''), '’', chr(39)), '‘', chr(39))),
      '\s+', ' ', 'g'
    )),
    ''
  );
$$;

create or replace function media_catalogue.tmdb_poster_path(url text)
returns text
language sql
immutable
set search_path = ''
as $$
  select substring(coalesce(url, '') from '^https://image\.tmdb\.org/t/p/[^/]+(/[^?#]+)');
$$;

create or replace function media_catalogue.provisional_items_can_share_rating(
  a public.media_items,
  b public.media_items
)
returns boolean
language sql
immutable
set search_path = ''
as $$
  with comparable_ids as (
    select pa.key, pa.value = pb.value as matches
    from jsonb_each_text(public.media_social_provider_ids(a.type::text, a.external_ids)) pa
    join jsonb_each_text(public.media_social_provider_ids(b.type::text, b.external_ids)) pb using (key)
  ), creators as (
    select
      media_catalogue.normalize_match_text(coalesce(nullif(btrim(a.director), ''), a.creator)) as first_creator,
      media_catalogue.normalize_match_text(coalesce(nullif(btrim(b.director), ''), b.creator)) as second_creator
  )
  select case
    when a.id = b.id then true
    when a.collection_id <> b.collection_id or a.type <> b.type then false
    when a.year is null or b.year is null or a.year <> b.year then false
    when public.media_reaction_work_key(a.type::text, a.title, a.year::integer)
      <> public.media_reaction_work_key(b.type::text, b.title, b.year::integer) then false
    when exists (select 1 from comparable_ids where key = 'open_library_work' and matches) then true
    when exists (select 1 from comparable_ids where not matches) then false
    when first_creator is not null and second_creator is not null and first_creator <> second_creator then false
    else true
  end
  from creators;
$$;

create or replace function media_catalogue.item_matches_canonical_corroboration(
  item public.media_items,
  target_defaults jsonb
)
returns boolean
language sql
immutable
set search_path = ''
as $$
  with norm as (
    select
      media_catalogue.normalize_match_text(item.title) as item_title,
      media_catalogue.normalize_match_text(target_defaults->>'title') as canon_title,
      media_catalogue.normalize_match_text(coalesce(nullif(btrim(item.director), ''), item.creator)) as item_creator,
      media_catalogue.normalize_match_text(coalesce(nullif(btrim(target_defaults->>'director'), ''), target_defaults->>'creator')) as canon_creator,
      media_catalogue.tmdb_poster_path(item.poster_url) as item_poster,
      media_catalogue.tmdb_poster_path(target_defaults->>'poster_url') as canon_poster
  )
  select
    item.year is not null
    and jsonb_typeof(target_defaults->'year') = 'number'
    and (target_defaults->>'year')::integer = item.year
    and norm.item_title is not null
    and (
      norm.item_title = norm.canon_title
      or (
        jsonb_typeof(target_defaults->'alternate_titles') = 'array'
        and exists (
          select 1
          from jsonb_array_elements_text(target_defaults->'alternate_titles') as alt(val)
          where media_catalogue.normalize_match_text(alt.val) = norm.item_title
        )
      )
    )
    and not (norm.item_creator is not null and norm.canon_creator is not null and norm.item_creator <> norm.canon_creator)
    and (
      (norm.item_creator is not null and norm.canon_creator is not null and norm.item_creator = norm.canon_creator)
      or (norm.item_poster is not null and norm.canon_poster is not null and norm.item_poster = norm.canon_poster)
    )
  from norm;
$$;

-- 2. Fix audited relinking: write array[]::text[] instead of NULL into
--    NOT NULL reconciliation_conflicts.resolved_fields on both disagreement
--    branches, and require registered identities with zero conflicting claims.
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
    where (target_item_ids is null or r.item_id = any(target_item_ids))
      and exists (
        select 1 from media_catalogue.title_identities ti where ti.title_id = t_mt.id
      )
      and not exists (
        select 1
        from jsonb_to_recordset(coalesce(le.work_claims, '[]'::jsonb)) as claim(provider text, work_id text)
        where not exists (
          select 1
          from media_catalogue.title_identities ti
          where ti.title_id = t_mt.id
            and ti.provider = claim.provider
            and ti.work_id = claim.work_id
        )
      )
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

    if not (has_target_umt and target_umt.managed_by_app) then
      if coalesce(array_length(disputed_fields, 1), 0) > 0 then
        insert into media_catalogue.reconciliation_conflicts (item_id, kind, evidence, recorded_at, resolved_fields, resolved_at)
        select item_id, 'metadata_disagreement',
          jsonb_build_object('fields', disputed_fields, 'title_id', grp.target_title_id),
          statement_timestamp(), array[]::text[], null
        from media_catalogue.item_map
        where user_id = grp.user_id and title_id = grp.target_title_id
        on conflict (item_id, kind) do update set
          evidence = excluded.evidence,
          resolved_fields = array[]::text[],
          resolved_at = null;
        get diagnostics affected_rows = row_count;
        total_meta_conflicts := total_meta_conflicts + affected_rows;
      end if;

      if next_rating_status = 'conflict' then
        insert into media_catalogue.reconciliation_conflicts (item_id, kind, evidence, recorded_at, resolved_fields, resolved_at)
        select item_id, 'rating_disagreement',
          jsonb_build_object('ratings', distinct_ratings, 'title_id', grp.target_title_id),
          statement_timestamp(), array[]::text[], null
        from media_catalogue.item_map
        where user_id = grp.user_id and title_id = grp.target_title_id
        on conflict (item_id, kind) do update set
          evidence = excluded.evidence,
          resolved_fields = array[]::text[],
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

-- 3. Tighten provisional rating sync: block yearless duplicates and conflicting
--    provider IDs across apply_canonical_star_rating, inherit_matching_star_rating,
--    and sync_matching_star_ratings while preserving valid same-owner sync.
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
      and media_catalogue.provisional_items_can_share_rating(anchor_item, m);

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

revoke all on all functions in schema media_catalogue from public, anon, authenticated, service_role;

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

revoke all on function public.inherit_matching_star_rating(), public.sync_matching_star_ratings() from public, anon, authenticated;

-- 4. Guard load_media_social against verified-vs-provisional provider ID
--    conflicts even when the relinked verified entry has empty external_ids.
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

revoke all on function public.load_media_social(uuid, boolean) from public, anon;
grant execute on function public.load_media_social(uuid, boolean) to authenticated;

-- 5. Replace unscoped 6-arg provider relink RPC with club-scoped, active-only,
--    corroborated 8-arg service_role-only RPC.
drop function if exists public.relink_provider_provisional_items(public.media_type, text, text, uuid, text, text);

create or replace function public.relink_provider_provisional_items(
  target_club_id uuid,
  acting_user_id uuid,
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
  target_mt media_catalogue.media_titles%rowtype;
  matched_ids uuid[] := array[]::uuid[];
begin
  if target_club_id is null
    or acting_user_id is null
    or not public.profile_is_active(acting_user_id)
    or not exists (
      select 1 from public.profiles p
      where p.id = acting_user_id and p.role = 'admin'
    )
    or not exists (
      select 1 from public.clubs cl
      where cl.id = target_club_id
    )
    or not exists (
      select 1 from public.club_memberships cm
      where cm.club_id = target_club_id and cm.user_id = acting_user_id
    )
  then
    raise insufficient_privilege using message = 'An active administrator in this club is required.';
  end if;

  if kind not in ('film', 'television')
    or media_catalogue.valid_provider_key(kind, provider_name, provider_work_id) is not true
    or target_title_id is null
    or nullif(btrim(evidence_reference), '') is null
  then
    raise invalid_parameter_value using message = 'A valid typed provider work key, target title ID and evidence reference are required.';
  end if;

  select mt.* into target_mt
  from media_catalogue.title_identities ti
  join media_catalogue.media_titles mt on mt.id = ti.title_id
  where ti.media_type = kind
    and ti.provider = provider_name
    and ti.work_id = provider_work_id
    and ti.title_id = target_title_id
    and mt.provisional_item_id is null;

  if not found then
    raise invalid_parameter_value using message = 'Verified canonical title identity mismatch.';
  end if;

  select coalesce(array_agg(distinct m.id order by m.id), array[]::uuid[])
  into matched_ids
  from public.club_memberships cm
  join public.collections c on c.owner_id = cm.user_id
  join public.libraries l on l.collection_id = c.id and l.deleted_at is null and l.type = 'screen'
  join public.media_items m on m.library_id = l.id and m.collection_id = c.id and m.deleted_at is null
  join media_catalogue.item_map im on im.item_id = m.id
  join media_catalogue.media_titles old_mt
    on old_mt.id = im.title_id and old_mt.provisional_item_id = m.id
  join media_catalogue.legacy_evidence le on le.item_id = m.id
  where cm.club_id = target_club_id
    and public.profile_is_active(cm.user_id)
    and m.type = kind
    and not exists (
      select 1
      from jsonb_to_recordset(coalesce(le.work_claims, '[]'::jsonb)) as claim(provider text, work_id text)
      where not exists (
        select 1
        from media_catalogue.title_identities ti
        where ti.title_id = target_title_id
          and ti.provider = claim.provider
          and ti.work_id = claim.work_id
      )
    )
    and (
      public.media_social_provider_ids(m.type::text, m.external_ids)->>provider_name = provider_work_id
      or (
        provider_name = 'tmdb'
        and target_work_key is not null
        and public.media_social_provider_ids(m.type::text, m.external_ids)->>'tmdb' is null
        and coalesce(jsonb_array_length(le.work_claims), 0) = 0
        and m.year is not null
        and 'title:' || md5(concat_ws(
          '|',
          m.type,
          lower(regexp_replace(btrim(replace(replace(m.title, '’', chr(39)), '‘', chr(39))), '\s+', ' ', 'g')),
          m.year
        )) = target_work_key
        and media_catalogue.item_matches_canonical_corroboration(m, target_mt.defaults)
        and not exists (
          select 1
          from media_catalogue.media_titles other_mt
          where other_mt.id <> target_title_id
            and other_mt.provisional_item_id is null
            and other_mt.media_type = kind
            and media_catalogue.item_matches_canonical_corroboration(m, other_mt.defaults)
        )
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

revoke all on function public.relink_provider_provisional_items(uuid, uuid, public.media_type, text, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.relink_provider_provisional_items(uuid, uuid, public.media_type, text, text, uuid, text, text) to service_role;

-- 6. Fix sync_seasonal_title_metadata to accept canonical:<uuid> for title/year
--    candidates without guessing media type on untyped title: keys.
create or replace function public.sync_seasonal_title_metadata(
  target_work_key text,
  target_tmdb_id text,
  is_christmas boolean,
  metadata jsonb default null,
  checked_ts timestamptz default statement_timestamp()
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  resolved_kind public.media_type;
  resolved_title uuid;
  trimmed_tmdb text := nullif(btrim(coalesce(target_tmdb_id, '')), '');
  requested_title uuid;
begin
  if trimmed_tmdb is null then
    return;
  end if;

  if target_work_key ~* '^canonical:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    requested_title := substring(target_work_key from 11)::uuid;
    select mt.id into resolved_title
    from media_catalogue.media_titles mt
    join media_catalogue.title_identities ti on ti.title_id = mt.id
    where mt.id = requested_title
      and mt.provisional_item_id is null
      and mt.media_type in ('film', 'television')
      and ti.provider = 'tmdb'
      and ti.work_id = trimmed_tmdb
    limit 1;

    if resolved_title is null then
      raise invalid_parameter_value using message = 'Verified canonical title and TMDB identity mismatch.';
    end if;
  elsif target_work_key like 'film:%' then
    resolved_kind := 'film';
  elsif target_work_key like 'television:%' then
    resolved_kind := 'television';
  else
    return;
  end if;

  if resolved_title is null then
    select ti.title_id into resolved_title
    from media_catalogue.title_identities ti
    join media_catalogue.media_titles mt on mt.id = ti.title_id and mt.provisional_item_id is null
    where ti.media_type = resolved_kind and ti.provider = 'tmdb' and ti.work_id = trimmed_tmdb
    limit 1;
  end if;

  if resolved_title is null then
    return;
  end if;

  insert into media_catalogue.seasonal_title_metadata (
    title_id, tmdb_id, christmas_match, checked_at, shelf_metadata, shelf_checked_at
  ) values (
    resolved_title, trimmed_tmdb, coalesce(is_christmas, false), checked_ts,
    metadata, case when metadata is not null then checked_ts else null end
  )
  on conflict (title_id) do update set
    tmdb_id = coalesce(excluded.tmdb_id, media_catalogue.seasonal_title_metadata.tmdb_id),
    christmas_match = excluded.christmas_match,
    checked_at = excluded.checked_at,
    shelf_metadata = coalesce(excluded.shelf_metadata, media_catalogue.seasonal_title_metadata.shelf_metadata),
    shelf_checked_at = coalesce(excluded.shelf_checked_at, media_catalogue.seasonal_title_metadata.shelf_checked_at);
end;
$$;

revoke all on function public.sync_seasonal_title_metadata(text, text, boolean, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.sync_seasonal_title_metadata(text, text, boolean, jsonb, timestamptz) to service_role;

-- 7. Resolve public.public_profiles Security Definer View finding while
--    keeping public.profiles RLS strict and preserving exact anon/auth visibility.
create table if not exists public.public_profile_directory (
  id uuid primary key references public.profiles(id) on delete cascade,
  username text not null,
  display_name text not null
);

alter table public.public_profile_directory enable row level security;

drop policy if exists "Visible public profiles" on public.public_profile_directory;
create policy "Visible public profiles"
  on public.public_profile_directory
  for select
  to anon, authenticated
  using (public.can_view_profile(id));

create or replace function public.sync_public_profile_directory()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.public_profile_directory (id, username, display_name)
  values (new.id, new.username, new.display_name)
  on conflict (id) do update set
    username = excluded.username,
    display_name = excluded.display_name;
  return new;
end;
$$;

revoke all on function public.sync_public_profile_directory() from public, anon, authenticated;

drop trigger if exists profiles_sync_public_directory on public.profiles;
create trigger profiles_sync_public_directory
  after insert or update of username, display_name on public.profiles
  for each row execute function public.sync_public_profile_directory();

insert into public.public_profile_directory (id, username, display_name)
select id, username, display_name
from public.profiles
on conflict (id) do update set
  username = excluded.username,
  display_name = excluded.display_name;

create or replace view public.public_profiles
with (security_invoker = true) as
select id, username, display_name
from public.public_profile_directory
where public.can_view_profile(id);

revoke all on public.public_profile_directory from public, anon, authenticated;
grant select on public.public_profile_directory to anon, authenticated;

revoke all on public.public_profiles from public, anon, authenticated;
grant select on public.public_profiles to anon, authenticated;
