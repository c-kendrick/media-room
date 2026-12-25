# Update 3A — Seasonal Shelves & Cinema Spotlights

Historical release or setup instructions follow. Check the [engineering index](engineering/README.md) and current rollout evidence before applying changes.

Home shows the club Watchlist, major seasonal shelves, incidental seasonal shelves, the weekly Cinema Spotlight, and member watchlists. Empty shelves are hidden. An empty Spotlight still consumes its scheduled week. The 52 approved Spotlights run in spreadsheet order from Monday 14 December 2026, the existing member rotation epoch, and repeat every 52 Mondays. Summer and winter are editorial themes in that cycle.

## Review and deployment

1. Apply [the Update 3A migration](../supabase/migrations/20261218010000_home_shelf_matches.sql) to the intended Supabase project after the preceding migrations, before deploying the new frontend. Use the project's migration workflow or run the complete file once in Supabase Studio's SQL Editor.
2. Deploy the **refresh-shelf-matches** Edge Function from this checkout using the existing Supabase deployment workflow. Its configuration is in `supabase/config.toml`. It reuses the project's `TMDB_API_KEY`. Keep the existing Christmas worker available while older clients may still call it.
3. After the frontend is available, open **Account → Shelf Matches → Refresh Shelf Matches** as an active administrator who belongs to the selected club. The full refresh includes inactive shelves and can be resumed after a provider interruption. Repeat per club as needed. Metadata is shared by canonical work key across clubs. Collection visibility and watchlist status are evaluated for the current viewer.
4. In **Account → Features**, preview **Seasonal Shelves & Cinema Spotlights** in the admin session. Use **Publish** only when ready for public release. **Disable** restores the previous Christmas-only seasonal presentation. The migration starts with the new feature disabled.

For CLI deployment after review, use PowerShell from a new window. Replace the project ref with the intended Supabase project ref. This command deploys the Edge Function after you have run the migration in the intended project.

```powershell
Set-Location -LiteralPath 'C:\Users\Christopher\Documents\Codex\2026-12-18\github-plugin-github-openai-curated-remote\work\media-room'
if (-not (Get-Command npx -ErrorAction SilentlyContinue)) { throw 'Install Node.js 22 or newer and reopen PowerShell.' }
$mediaRoomProjectRef = Read-Host 'Supabase project ref for Update 3A'
if ($mediaRoomProjectRef -notmatch '^[a-z]{20}$') { throw 'Invalid Supabase project ref.' }
npx --yes supabase projects list
if ($LASTEXITCODE -ne 0) {
    npx --yes supabase login
    if ($LASTEXITCODE -ne 0) { throw 'Supabase login failed.' }
}
npx --yes supabase functions deploy refresh-shelf-matches --project-ref $mediaRoomProjectRef
if ($LASTEXITCODE -ne 0) { throw 'Function deployment failed.' }
```

## Matching and editorial maintenance

Broad matches combine catalogue genres, years and ratings with cached TMDB metadata. For Beyond Hollywood, a work needs a known non-US origin or production country and no listed US origin or production country. Cultural occasions require relevant evidence. Verified categories such as Women Behind the Camera, directorial debuts, Oscar winners, cult films, standalone works, winter comforts and monochrome titles use starter selections and manual evidence. Their shelves may be empty if the permitted catalogue has no verified works. The Star Wars selection uses [Lucasfilm's guide](https://www.starwars.com/news/star-wars-movies-and-series-guide). The starter selections also draw on [BFI creator credits](https://www.bfi.org.uk/film/05de9593-0f88-5bb3-8400-885e5ea54e78/lady-bird), [Criterion's release notes](https://www.criterion.com/films/27871-12-angry-men), [Academy results](https://www.oscars.org/oscars/ceremonies/2020), [the Academy Museum](https://www.academymuseum.org/programs/detail/rocky-horror-picture-show-018cfa79-a4fc-6bfa-5e1d-593442d8d3c8) and [BFI's seasonal picks](https://www.bfi.org.uk/sight-and-sound/lists/12-films-christmas-filmmakers-their-festive-favourites).

An editor with Supabase SQL access can add a match or set `included = false` to suppress one. Use a shelf ID from `src/home-shelf-definitions.js` (or `seasonal-christmas`) and a typed key such as `film:tmdb:389`. For media without a verified provider ID, use its work key from the existing `seasonal_catalogue_candidates` function in an authenticated club context. Keep an evidence note with every change. Overrides survive metadata refresh and can only change the treatment of existing visible works. To return to automatic matching, delete the specific override row.

```sql
insert into public.home_shelf_overrides (shelf_id, work_key, included, reason)
values ('spotlight-monochrome', 'film:tmdb:389', true,
        'Criterion release notes identify the 1957 film as black and white.')
on conflict (work_key, shelf_id) do update
set included = excluded.included, reason = excluded.reason;
```

The calendar uses [Hong Kong Observatory conversion tables](https://www.hko.gov.hk/en/gts/time/conversion.htm), the Hebrew calendar checked against [Hebcal](https://www.hebcal.com/holidays/2027), and [Munich’s published Oktoberfest opening rule](https://www.oktoberfest.de/en/information/service-for-visitors/faqs-for-wiesn-visitors). Extend the two stored lunar anchors before the final supported year. The April Fools window is 1–7 April inclusive.
