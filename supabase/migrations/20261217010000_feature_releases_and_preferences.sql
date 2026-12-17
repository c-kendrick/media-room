alter table public.home_feature_flags
  drop constraint home_feature_flags_id_check,
  add constraint feature_id_format check (id ~ '^[a-z][a-z0-9_]{0,63}$'),
  add column permanently_live boolean not null default false,
  add column requires text references public.home_feature_flags(id),
  add constraint permanent_features_are_live check (not permanently_live or live);

alter table public.home_feature_audit add column permanently_live boolean not null default false;

with accepted as (
  update public.home_feature_flags set live = true, permanently_live = true
  where id in ('home_redesign', 'christmas_shelf', 'christmas_theme')
  returning id
)
insert into public.home_feature_audit (feature_id, live, permanently_live, actor_id)
select id, true, true, '00000000-0000-0000-0000-000000000000'::uuid from accepted;

comment on column public.home_feature_audit.actor_id is
  'Authenticated administrator, or the nil UUID for a reviewed migration.';

insert into public.home_feature_flags(id) values ('account_settings'), ('wrapped_2026');
insert into public.home_feature_flags(id, requires)
values ('date_logged_prompt', 'account_settings'), ('new_item_placement', 'account_settings');

create or replace function public.get_home_features()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'admin', public.can_manage_home_features(),
    'live', coalesce(jsonb_object_agg(id, live), '{}'::jsonb),
    'permanent', coalesce(jsonb_object_agg(id, permanently_live) filter (where permanently_live), '{}'::jsonb)
  ) from public.home_feature_flags;
$$;

create function public.set_feature_release(feature_id text, release_state text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  feature public.home_feature_flags;
  prerequisite public.home_feature_flags;
begin
  if not public.can_manage_home_features() then
    raise insufficient_privilege using message = 'An active administrator account is required.';
  end if;
  perform id from public.home_feature_flags order by id for update;
  select * into feature from public.home_feature_flags where id = feature_id;
  if not found or release_state is null or release_state not in ('disabled', 'published', 'permanent') then
    raise invalid_parameter_value using message = 'Unknown feature or release state.';
  end if;
  if feature.permanently_live then
    raise check_violation using message = 'This feature is permanently integrated.';
  end if;
  if release_state = 'disabled' and exists (
    select 1 from public.home_feature_flags where requires = feature_id and live
  ) then
    raise check_violation using message = 'Disable dependent features first.';
  end if;
  if release_state = 'permanent' and not feature.live then
    raise check_violation using message = 'Publish this feature before fully publishing it.';
  end if;
  if release_state <> 'disabled' and feature.requires is not null then
    select * into prerequisite from public.home_feature_flags where id = feature.requires;
    if not prerequisite.live then
      raise check_violation using message = 'Publish the required feature first.';
    end if;
    if release_state = 'permanent' and not prerequisite.permanently_live then
      raise check_violation using message = 'Fully publish the required feature first.';
    end if;
  end if;
  update public.home_feature_flags
  set live = release_state <> 'disabled', permanently_live = release_state = 'permanent'
  where id = feature_id and (live is distinct from (release_state <> 'disabled') or release_state = 'permanent');
  if found then
    insert into public.home_feature_audit(feature_id, live, permanently_live, actor_id)
    values (feature_id, release_state <> 'disabled', release_state = 'permanent', auth.uid());
  end if;
  return public.get_home_features();
end;
$$;

-- Keep older clients subject to the same permanent and dependency protections.
create or replace function public.set_home_feature(feature_id text, go_live boolean)
returns jsonb language sql security definer set search_path = '' as $$
  select public.set_feature_release(feature_id, case go_live when true then 'published' when false then 'disabled' end);
$$;

create function public.feature_available(feature_id text, device_preview boolean)
returns boolean language sql stable set search_path = '' as $$
  select coalesce((
    select (f.live and (f.requires is null or dep.live))
      or (device_preview is true and public.can_manage_home_features())
    from public.home_feature_flags f
    left join public.home_feature_flags dep on dep.id = f.requires
    where f.id = feature_id
  ), false);
$$;

create table public.media_room_preferences (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  new_item_placement text not null default 'beginning' check (new_item_placement in ('beginning', 'end')),
  prompt_for_logged_date boolean not null default true
);
alter table public.media_room_preferences enable row level security;
revoke all on public.media_room_preferences from public, anon, authenticated;

create function public.get_media_room_preferences(device_preview boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.profile_is_active(auth.uid()) or not public.feature_available('account_settings', device_preview) then
    raise insufficient_privilege using message = 'Account Settings are unavailable.';
  end if;
  return coalesce(
    (select to_jsonb(p) - 'user_id' from public.media_room_preferences p where p.user_id = auth.uid()),
    '{"new_item_placement":"beginning","prompt_for_logged_date":true}'::jsonb
  );
end;
$$;

create function public.save_media_room_preferences(
  placement text default null, prompt_for_date boolean default null, device_preview boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.profile_is_active(auth.uid())
    or not public.feature_available('account_settings', device_preview)
    or (placement is not null and not public.feature_available('new_item_placement', device_preview))
    or (prompt_for_date is not null and not public.feature_available('date_logged_prompt', device_preview)) then
    raise insufficient_privilege using message = 'This preference is unavailable.';
  end if;
  insert into public.media_room_preferences as p(user_id, new_item_placement, prompt_for_logged_date)
  values (auth.uid(), coalesce(placement, 'beginning'), coalesce(prompt_for_date, true))
  on conflict (user_id) do update
    set new_item_placement = coalesce(placement, p.new_item_placement),
        prompt_for_logged_date = coalesce(prompt_for_date, p.prompt_for_logged_date);
  return public.get_media_room_preferences(device_preview);
end;
$$;

revoke all on function public.set_feature_release(text,text), public.feature_available(text,boolean),
  public.get_media_room_preferences(boolean), public.save_media_room_preferences(text,boolean,boolean)
  from public, anon, authenticated;
grant execute on function public.set_feature_release(text,text),
  public.get_media_room_preferences(boolean), public.save_media_room_preferences(text,boolean,boolean) to authenticated;
