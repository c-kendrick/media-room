-- Keep the owner rating on each item for existing readers, exports, and
-- shared collection snapshots. Synchronize only copies in the same collection.
create index if not exists media_items_star_match_idx on public.media_items(collection_id, type, year);

-- Use the most recently updated rated copy, preferring active copies. An
-- unrated duplicate must not clear an existing rating during the migration.
do $$
begin
  alter table public.media_items disable trigger media_items_enforce_star_rating_owner;
  alter table public.media_items disable trigger enforce_collaborative_media_integrity;

  with rated_copies as (
    select id, collection_id, type, year, star_rating, deleted_at, updated_at,
      public.media_reaction_work_key(type::text,title,year::integer) as work_key
    from public.media_items where star_rating is not null
  ), ratings as (
    select distinct on (collection_id,work_key) collection_id, type, year, work_key, star_rating
    from rated_copies
    order by collection_id,work_key,(deleted_at is not null),updated_at desc nulls last,id
  )
  update public.media_items item set star_rating=ratings.star_rating
  from ratings
  where item.collection_id=ratings.collection_id and item.type=ratings.type
    and item.year is not distinct from ratings.year
    and public.media_reaction_work_key(item.type::text,item.title,item.year::integer)=ratings.work_key
    and item.star_rating is distinct from ratings.star_rating;

  alter table public.media_items enable trigger enforce_collaborative_media_integrity;
  alter table public.media_items enable trigger media_items_enforce_star_rating_owner;
end $$;

create or replace function public.inherit_matching_star_rating()
returns trigger language plpgsql security definer set search_path=public as $$
declare
  target_key text := public.media_reaction_work_key(new.type::text,new.title,new.year::integer);
  matching_rating numeric;
begin
  if tg_op='UPDATE' and new.collection_id=old.collection_id
    and target_key=public.media_reaction_work_key(old.type::text,old.title,old.year::integer) then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(new.collection_id::text || ':' || target_key,0));
  if tg_op='INSERT' and new.star_rating is not null then return new; end if;

  select item.star_rating into matching_rating
  from public.media_items item
  where item.collection_id=new.collection_id and item.id<>new.id and item.type=new.type
    and item.year is not distinct from new.year
    and public.media_reaction_work_key(item.type::text,item.title,item.year::integer)=target_key
  order by item.updated_at desc nulls last,item.id limit 1;
  if found then new.star_rating := matching_rating; end if;
  return new;
end $$;

drop trigger if exists media_items_inherit_matching_star_rating on public.media_items;
create trigger media_items_inherit_matching_star_rating
before insert or update of collection_id,type,title,year on public.media_items
for each row execute function public.inherit_matching_star_rating();

create or replace function public.sync_matching_star_ratings()
returns trigger language plpgsql security definer set search_path=public as $$
declare
  target_key text := public.media_reaction_work_key(new.type::text,new.title,new.year::integer);
  current_rating numeric;
begin
  perform pg_advisory_xact_lock(hashtextextended(new.collection_id::text || ':' || target_key,0));
  select star_rating into current_rating from public.media_items where id=new.id;
  update public.media_items item set star_rating=current_rating
  where item.collection_id=new.collection_id and item.id<>new.id and item.type=new.type
    and item.year is not distinct from new.year
    and public.media_reaction_work_key(item.type::text,item.title,item.year::integer)=target_key
    and item.star_rating is distinct from current_rating;
  return null;
end $$;

drop trigger if exists media_items_sync_inserted_star_rating on public.media_items;
create trigger media_items_sync_inserted_star_rating
after insert on public.media_items
for each row when (new.star_rating is not null)
execute function public.sync_matching_star_ratings();

drop trigger if exists media_items_sync_updated_star_rating on public.media_items;
create trigger media_items_sync_updated_star_rating
after update of star_rating on public.media_items
for each row when (old.star_rating is distinct from new.star_rating)
execute function public.sync_matching_star_ratings();

create or replace function public.set_media_star_rating(target_media_item_id uuid, rating_value numeric)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  target public.media_items%rowtype;
  target_key text;
begin
  if not public.profile_is_active(auth.uid()) then raise exception 'Approved active account required'; end if;
  if rating_value is not null and (rating_value not between 0.5 and 5 or rating_value * 2 <> trunc(rating_value * 2)) then
    raise exception 'Use a rating from half a star to five stars';
  end if;
  select item.* into target from public.media_items item
  join public.collections collection on collection.id=item.collection_id and collection.owner_id=auth.uid()
  where item.id=target_media_item_id;
  if not found then raise exception 'Only the collection owner can change a star rating'; end if;

  target_key := public.media_reaction_work_key(target.type::text,target.title,target.year::integer);
  perform pg_advisory_xact_lock(hashtextextended(target.collection_id::text || ':' || target_key,0));
  update public.media_items item set star_rating=rating_value
  where item.id=target.id and item.collection_id=target.collection_id
    and public.media_reaction_work_key(item.type::text,item.title,item.year::integer)=target_key
  returning * into target;
  if not found then raise exception 'The item changed. Reopen it and try again'; end if;
  return jsonb_build_object('star_rating',target.star_rating);
end $$;

revoke all on function public.inherit_matching_star_rating(), public.sync_matching_star_ratings() from public, anon, authenticated;
revoke all on function public.set_media_star_rating(uuid,numeric) from public, anon;
grant execute on function public.set_media_star_rating(uuid,numeric) to authenticated;

notify pgrst, 'reload schema';
