# Architecture and repository map

Kit Media Room is a React catalogue with browser and TV editions. Vite builds both as static pages for GitHub Pages. Supabase supplies Auth, a PostgREST API over PostgreSQL and Deno/TypeScript Edge Functions for external metadata. The Java Android TV app hosts the TV web page in a fullscreen WebView.

## Where to start in the repository

| Path | Responsibility |
| --- | --- |
| [index.html](../../index.html), [tv/index.html](../../tv/index.html), [src/main.jsx](../../src/main.jsx), [vite.config.js](../../vite.config.js) | Web and TV entry points, common React mount and relative-base build. Production service worker registration is web-only. |
| [src/App.jsx](../../src/App.jsx) | Account and navigation state, collection/library loading, feature composition, optimistic writes, drawers and dialogs. Search by symbol, such as `App`, `MediaView`, `MediaShelf`, `ArrangeShelfDialog` or `MediaDrawer`. |
| [src/](../../src/) | Feature components, CSS and focused helpers. Service modules include `auth.js`, `supabase.js`, `supabase-data.js`, `media-write.js`, `social.js` and `collection-share.js`. |
| [src/tv/](../../src/tv/) and [android-tv/](../../android-tv/) | TV rendering, focus and search in React. The Android module handles WebView hosting, platform input and error recovery. |
| [public/](../../public/) | Static catalogue fallback, Pages 404 route handling, PWA manifest, service worker and assets. |
| [supabase/](../../supabase/) | Ordered schema and behavior migrations, Edge Functions, local configuration, tests and separate operational/manual SQL. |
| [scripts/](../../scripts/), [tests/](../../tests/) and [deploy workflow](../../.github/workflows/deploy.yml) | Import/export and benchmarks, Node and database verification, Pages build and delivery. |

## Read and write flows

- **Account and access.** [auth.js](../../src/auth.js) calls Supabase Auth, stores the session in local storage, refreshes it and resolves the user’s profile by Auth ID. `App` derives edit, reaction and admin UI controls from the account and route. [supabase.js](../../src/supabase.js) supplies the publishable key and passes the user bearer token when available. PostgreSQL policies and RPC checks decide access.
- **Catalogue reads.** [data.js](../../src/data.js) routes to collection or Main Watchlist loaders in [supabase-data.js](../../src/supabase-data.js). A known library can use `load_collection_library` to hydrate cards, shelves and memberships together. Legacy section and direct REST paths handle older schemas. `mapSnapshot` normalizes rows to the UI shape, including `lists` and shelf positions. The app can fetch full item/section details separately. The default catalogue can fall back to [media-data.json](../../public/media-data.json). An explicitly requested collection surfaces a load error when unavailable.
- **Navigation and state.** Shared orchestration is in React hooks and refs in `App`. `MediaView` and `TvRoom` own presentation state. [library-loading.js](../../src/library-loading.js) scopes requests and tracks loading, timeouts and errors. [section-cache.js](../../src/section-cache.js) persists eligible snapshots in IndexedDB by account, collection and library or section. Recent libraries, last-page selections and TV position use browser storage. The account session and administrator-device preview have separate lifetimes.
- **Writes.** UI handlers call feature services and reconcile optimistic updates with server results or recover on failure. [media-write.js](../../src/media-write.js) uses REST for simple record edits and RPCs for operations that need multiple related changes. Keep the active view, background snapshots and invalidation behavior in sync when introducing a mutation.
- **Derived views.** Main Watchlist aggregates eligible Film & TV shelves from the selected club. [home-update.js](../../src/home-update.js) presents that snapshot as Club Home and adds seasonal rows to the view. Activity, Favourites and Wrapped fetch separate permission-checked payloads. The Android WebView uses these same web entry points and backend contracts for the capabilities exposed on TV.
- **External integrations.** The browser calls [Supabase Edge Functions](../../supabase/functions/) for enrichment, availability and seasonal matching. Provider credentials and privileged requests stay in those server-side paths. The catalogue runtime has no separate application server in this repository.
