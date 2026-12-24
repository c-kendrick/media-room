-- Forward migration: attribute future provider-driven relinks in
-- media_catalogue.version_history.actor_id to the verified initiating admin,
-- while preserving NULL actor_id semantics for unattributed system relinks and
-- leaving all historical audit rows untouched.
--
-- Never mutates public.media_items, historical version_history rows, or
-- wrapped_history-journaled tables. Keeps canonical_titles and
-- canonical_identity reversible (permanently_live = false).

-- 1. Replace the 1-arg internal relink helper with an optional-actor 2-arg
--    helper so single-arg system callers continue to record actor_id = NULL,
--    explicit callers record their verified actor, and no ambiguous overload
--    exists.
drop function if exists media_catalogue.relink_reviewed_provisional_items(uuid[]);

create or replace function media_catalogue.relink_reviewed_provisional_items(
  target_item_ids uuid[] default null,
  acting_user_id uuid default null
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
      grp.user_id, grp.target_title_id, acting_user_id, 'relink', first_item_id, prior_overrides, next_overrides, prior_snapshots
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

revoke all on all functions in schema media_catalogue from public, anon, authenticated, service_role;

-- 2. Forward the verified initiating club admin to relink_reviewed_provisional_items
--    while keeping the exact service_role-only signature, authorization, club
--    scope, active-item filter, and evidence corroboration requirements.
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

  return media_catalogue.relink_reviewed_provisional_items(matched_ids, acting_user_id);
end;
$$;

revoke all on function public.relink_provider_provisional_items(uuid, uuid, public.media_type, text, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.relink_provider_provisional_items(uuid, uuid, public.media_type, text, text, uuid, text, text) to service_role;
