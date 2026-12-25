# Development and verification

## Web and TV web edition

Use Node 22.5 or later as declared in [package.json](../../package.json). The Pages workflow uses Node 22 and the lockfile.

```sh
npm ci
npm run dev
npm test
npm run build
git diff --check
```

Vite serves the browser edition at `http://127.0.0.1:4175/` and the TV edition at `/tv/`. Use `npm run preview` on port 4176 to serve the production build in `dist/`. Preserve relative paths for GitHub Pages and test short public links with the [404 recovery page](../../public/404.html) when changing routing. A push to `main` runs the [Pages workflow](../../.github/workflows/deploy.yml), which builds and runs the npm invariant suite. The [pull request workflow](../../.github/workflows/verification.yml) adds the swipe and Wrapped suites, Chromium fixtures, Edge checks, and isolated SQL in legacy and canonical-live modes.

The browser client reads its endpoint and publishable key from [src/supabase.js](../../src/supabase.js). There is no Vite environment-variable override in that module. For live end-to-end work, point a disposable checkout/build at an isolated Supabase project or local instance with matching migrations and public client configuration. Check Auth site and redirect settings against [auth.js](../../src/auth.js) for confirmation and password recovery. A synthetic data or static fallback run covers browsing. Authenticated writes need a migrated backend.

Reuse the UI patterns in [AGENTS.md](../../AGENTS.md) and the closest existing component and stylesheet. Keep view state in the corresponding React layer, transport calls in service modules, and reusable transformations in focused helpers. Use the shared request client for named RPC JSON bodies and preserve optimistic success and failure paths.

## Supabase

[config.toml](../../supabase/config.toml) configures the Supabase CLI and PostgreSQL 17. Use the CLI and a container runtime for a fresh local stack. Before starting or resetting it, review the migration prerequisites, especially the [Wrapped preservation migration](../../supabase/migrations/20261217050000_wrapped_annual_preservation.sql), which requires `track_commit_timestamp` and a pre-cutoff installation. The configured seed path `supabase/seed.sql` is absent from the tree. Disable or supply seeding in a disposable local configuration if needed.

Edge Functions use Supabase runtime variables `SUPABASE_URL`, `SUPABASE_ANON_KEY` and, in privileged paths, `SUPABASE_SERVICE_ROLE_KEY`. Supply provider secrets only where applicable. Edge code reads `TMDB_API_KEY`, `GOOGLE_BOOKS_API_KEY`, `RAWG_API_KEY` and `STEAMGRIDDB_API_KEY`. Keep provider keys and service-role credentials out of frontend builds and source control. Use the local Edge runtime or an isolated project when testing. The [SQLite export and administrative import scripts](../../scripts/) have distinct inputs and side effects. Check the intended target before running administrative imports.

## Android wrapper

For browser-side TV work, start at `/tv/` and use arrow keys, Enter and Back to check focus, then use a physical remote for platform behavior. For wrapper changes, open [android-tv](../../android-tv/) in Android Studio or run `./gradlew :app:assembleDebug` from that directory. On Windows use `gradlew.bat`. The module requires JDK 17 and Android SDK Platform 36, with Android 8.0 as the minimum device version. The [wrapper README](../../android-tv/README.md) gives the APK location and signing requirements.

The normal APK loads the hosted TV route. For isolated WebView testing, point a disposable debug build at the matching HTTPS review host and route. Check D-pad focus and Back through a drawer or dialog, keyboard behavior, focus restoration, network retry and restart. Browser keyboard checks cover the React edition and leave Android-specific behavior for device verification.

## Choose checks by change

| Change | Verification |
| --- | --- |
| Shared JS behavior or build | `npm test` runs [project-invariants.test.mjs](../../tests/project-invariants.test.mjs), a mix of behavior tests and source/migration assertions. Run `npm run build` for both entry points. |
| Swipe or Wrapped refinements | Run the extra suites explicitly with `node --test tests/navigation-swipe.test.mjs tests/wrapped-refinements.test.mjs`. |
| SQL, RPC or visibility | Run the relevant [Supabase SQL tests](../../supabase/tests/) with `supabase test db` on a disposable migrated stack. Run targeted [`*-database.sql` scripts](../../tests/) with `psql -v ON_ERROR_STOP=1 -f tests/<name>-database.sql` against that stack using the appropriate local role. `bash scripts/test-isolated-sql.sh` starts its own temporary PostgreSQL cluster with a controlled pre-cutoff clock. The Wrapped preservation script commits fixtures and advances a private boundary. Check its prerequisites in the file before running. |
| UI, navigation or loading | Exercise affected flows at desktop and mobile widths, including pending, failed and empty states. For TV, include remote focus across the rail, poster sets, search and modal close. |
| Performance or TV focus regression | Build first, then use [benchmark-web.mjs](../../scripts/benchmark-web.mjs) or [benchmark-tv.mjs](../../scripts/benchmark-tv.mjs). Both use loopback fixtures and Chromium. The scripts document arguments and scenario options. |
