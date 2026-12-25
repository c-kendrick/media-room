-- Accept exact RAWG game records while leaving legacy RAWG hints provisional.
-- The legacy alias is retained for existing social consumers.
create or replace function media_catalogue.valid_provider_key(
  kind public.media_type, provider text, work_id text
)
returns boolean language sql immutable strict set search_path = '' as $$
  select case provider
    when 'tmdb' then kind in ('film', 'television') and work_id ~ '^[1-9][0-9]{0,9}$'
    when 'imdb' then kind in ('film', 'television') and work_id ~ '^tt[0-9]{1,20}$'
    when 'open_library_work' then kind = 'book' and work_id ~ '^[1-9][0-9]{0,19}W$'
    when 'rawg' then kind = 'game' and work_id ~ '^[1-9][0-9]{0,14}$'
    else false
  end;
$$;

create or replace function media_catalogue.clean_external_ids(kind public.media_type, raw_ids jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  with hints as (
    select public.media_social_provider_ids(kind::text, coalesce(raw_ids, '{}'::jsonb)) as ids
  ), book_claims as (
    select case
      when key = 'open_library_work' and media_catalogue.valid_provider_key(kind, key, raw_ids->>key)
        then raw_ids->>key
      else upper(substring(btrim(raw_ids->>key) from
        '(?i)^(?:(?:https://openlibrary[.]org)?/works/)?OL([1-9][0-9]{0,19}W)/?$'))
      end as work_id
    from unnest(array['open_library_work', 'open_library', 'openlibrary', 'open_library_id']) as claim(key)
    where kind = 'book' and nullif(raw_ids->>key, '') is not null
  ), book_work as (
    select min(work_id) as work_id from book_claims
    having count(distinct work_id) = 1 and count(work_id) = count(*)
      and nullif(raw_ids->>'open_library_edition', '') is null
      and nullif(raw_ids->>'google_books', '') is null
      and nullif(raw_ids->>'google_books_id', '') is null
  ), game_record as (
    select raw_ids->>'rawg_game' as game_id
    where kind = 'game'
      and media_catalogue.valid_provider_key(kind, 'rawg', raw_ids->>'rawg_game')
      and coalesce(nullif(raw_ids->>'rawg', ''), raw_ids->>'rawg_game') = raw_ids->>'rawg_game'
      and coalesce(nullif(raw_ids->>'rawg_id', ''), raw_ids->>'rawg_game') = raw_ids->>'rawg_game'
  ), candidates as (
    select 'tmdb'::text as key, hints.ids->>'tmdb' as value from hints
      where kind in ('film', 'television') and hints.ids ? 'tmdb'
        and media_catalogue.valid_provider_key(kind, 'tmdb', hints.ids->>'tmdb')
    union all
    select 'imdb', hints.ids->>'imdb' from hints
      where kind in ('film', 'television') and hints.ids ? 'imdb'
        and media_catalogue.valid_provider_key(kind, 'imdb', hints.ids->>'imdb')
    union all
    select 'open_library_work', work_id from book_work
    union all
    select 'open_library', 'OL' || work_id from book_work
    union all
    select 'rawg_game', game_id from game_record
    union all
    select 'rawg', game_id from game_record
  )
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from candidates;
$$;

-- A cleared field on a verified book or game is a deliberate personal override.
create or replace function public.save_enrichment_if_blank(
  target_media_item_id uuid,
  changes jsonb,
  catalogue_preview boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  item public.media_items%rowtype;
  owner_id uuid;
  effective jsonb;
  applicable jsonb;
  catalogue_active boolean := public.feature_available('canonical_titles', catalogue_preview);
begin
  if not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  if jsonb_typeof(changes) <> 'object' or changes is null or exists (
    select 1 from jsonb_object_keys(changes) k
    where k not in ('year', 'creator', 'director', 'description', 'poster_url', 'format', 'platforms', 'genres', 'runtime')
  ) then
    raise invalid_parameter_value using message = 'Invalid enrichment fields.';
  end if;

  if catalogue_active then
    perform 1 from media_catalogue.item_map im
    join media_catalogue.user_media_titles uv using (user_id, title_id)
    where im.item_id = target_media_item_id and im.user_id = actor
    for update of uv;
  end if;
  select * into item from public.media_items m where m.id = target_media_item_id for update of m;
  if not found or not public.media_social_item_is_visible(item) then
    raise insufficient_privilege using message = 'Visible active media item required.';
  end if;
  select c.owner_id into strict owner_id from public.collections c where c.id = item.collection_id;
  if actor <> owner_id and not public.is_admin() and not coalesce(
    actor = item.contributor_id and item.contributed_to_shelf_id is not null
      and public.shelf_collaboration_is_active(item.contributed_to_shelf_id, actor)
      and public.collaborative_media_membership_is_valid(item.id, item.contributed_to_shelf_id, actor),
    false
  ) then
    raise insufficient_privilege using message = 'Item enrichment access is required.';
  end if;

  effective := media_catalogue.effective_media_json(item, catalogue_active, false, false);
  select coalesce(jsonb_object_agg(field.key, field.value), '{}'::jsonb) into applicable
  from jsonb_each(changes) field
  where (effective->field.key is null or effective->field.key in ('null'::jsonb, '[]'::jsonb)
    or (jsonb_typeof(effective->field.key) = 'string' and btrim(effective->>field.key) = ''))
    and not (
      catalogue_active and item.type in ('book', 'game') and exists (
        select 1
        from media_catalogue.item_map im
        join media_catalogue.user_media_titles uv using (user_id, title_id)
        where im.item_id = item.id
          and media_catalogue.is_verified_title(im.title_id)
          and uv.metadata_overrides ? field.key
      )
    )
    and field.value not in ('null'::jsonb, '[]'::jsonb)
    and (jsonb_typeof(field.value) <> 'string' or btrim(field.value #>> '{}') <> '');

  if applicable = '{}'::jsonb then
    return '{"applied":{},"affected_item_ids":[],"affected_library_ids":[]}'::jsonb;
  end if;
  return public.save_media_item_details(item.id, applicable, array[]::text[], false, catalogue_preview)
    || jsonb_build_object('applied', applicable);
end;
$$;
