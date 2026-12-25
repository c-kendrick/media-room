insert into public.home_feature_flags (id, live, permanently_live)
values ('valentine_theme', false, false)
on conflict (id) do nothing;
