insert into public.home_feature_flags (id, live, permanently_live)
values ('new_year_theme', false, false)
on conflict (id) do nothing;
