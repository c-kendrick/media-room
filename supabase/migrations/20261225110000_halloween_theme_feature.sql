insert into public.home_feature_flags (id, live, permanently_live)
values ('halloween_theme', false, false)
on conflict (id) do nothing;
