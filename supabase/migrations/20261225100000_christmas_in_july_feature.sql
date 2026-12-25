insert into public.home_feature_flags (id, live, permanently_live, requires)
values ('christmas_in_july', false, false, 'seasonal_spotlights')
on conflict (id) do nothing;
