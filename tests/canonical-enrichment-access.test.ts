import { strict as assert } from 'node:assert';

const active = { role: 'member', approved_at: '2026-12-01', rejected_at: null, deactivated_at: null };
const unavailableProfiles = [
  { ...active, role: 'admin', deactivated_at: '2026-12-03' },
  { ...active, approved_at: null },
  { ...active, rejected_at: '2026-12-02' },
];

Deno.test('enrichment checks the account and active item scope before lookup or mutation', async () => {
  const handlers: ((request: Request) => Response | Promise<Response>)[] = [];
  const originalServe = Deno.serve;
  const originalFetch = globalThis.fetch;
  const settings = {
    SUPABASE_URL: 'https://database.example.invalid',
    SUPABASE_ANON_KEY: 'synthetic-key',
    TMDB_API_KEY: 'synthetic-tmdb-key',
    RAWG_API_KEY: 'synthetic-rawg-key',
    SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-key',
  };
  const priorSettings = Object.keys(settings).map((key) => [key, Deno.env.get(key)] as const);
  for (const [key, value] of Object.entries(settings)) Deno.env.set(key, value);
  let profile = active as { role: string; approved_at: string | null; rejected_at: string | null; deactivated_at: string | null };
  let signedIn = true;
  let binned = false;
  let removedLibrary = false;
  let owner = 'caller';
  let contributor = false;
  let effectiveUnavailable = false;
  const requests: string[] = [];
  let bookStatus = 200;
  let bookGateDenied = false;
  let rawgDifferentRecord = false;
  let rawgAmbiguous = false;
  let batchEntries: Record<string, unknown>[] | null = null;
  const batchChanges: unknown[] = [];

  try {
    Deno.serve = ((handler: (request: Request) => Response | Promise<Response>) => {
      handlers.push(handler);
    }) as typeof Deno.serve;
    await import('../supabase/functions/enrich-details/index.ts');
    await import('../supabase/functions/enrich-poster/index.ts');

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const path = url.pathname;
      requests.push(path);
      const body = (value: unknown, status = 200) => Promise.resolve(Response.json(value, { status }));
      if (path === '/auth/v1/user') return signedIn
        ? body({ id: 'caller', aud: 'authenticated' }) : body({ message: 'Invalid session' }, 401);
      if (path === '/rest/v1/profiles') return body(profile);
      if (path === '/rest/v1/collections') return body({ id: 'collection', owner_id: owner });
      if (path === '/rest/v1/media_items') {
        assert.equal(url.searchParams.get('deleted_at'), 'is.null');
        assert.equal(url.searchParams.get('libraries.deleted_at'), 'is.null');
        if (batchEntries) return body(batchEntries);
        if (binned || removedLibrary) return body({ code: 'PGRST116', message: 'No rows' }, 406);
        return body({
          id: 'item', collection_id: 'collection', type: 'film', title: 'Synthetic Work', year: 2020,
          contributor_id: contributor ? 'caller' : null, contributed_to_shelf_id: contributor ? 'shared-shelf' : null,
        });
      }
      if (path === '/rest/v1/rpc/load_effective_media_items') return effectiveUnavailable
        ? body({ code: '57014', message: 'Timed out' }, 503) : body(batchEntries ?? [{ id: 'item' }]);
      if (path === '/rest/v1/rpc/save_enrichment_if_blank') return request.json().then((payload) => {
        batchChanges.push(payload);
        return body({ applied: payload.changes });
      });
      if (path === '/rest/v1/rpc/claim_enrichment_request') return body({ allowed: true });
      if (path === '/rest/v1/rpc/shelf_collaboration_is_active' ||
        path === '/rest/v1/rpc/collaborative_media_membership_is_valid') return body(contributor);
      if (path === '/rest/v1/rpc/search_canonical_titles') return bookGateDenied
        ? body({ code: '42501', message: 'Disabled' }, 403) : body([]);
      if (path === '/rest/v1/rpc/ensure_provider_canonical_title') {
        return request.json().then((payload) => {
          if (payload.kind === 'game') {
            assert.equal(payload.provider_name, 'rawg');
            assert.equal(payload.provider_work_id, '72002');
            assert.equal(payload.canonical_defaults.title, 'Fixture Game Remastered');
            assert.equal(payload.canonical_defaults.platforms, undefined);
            return body({ title_id: 'game-canonical-id' });
          }
          assert.equal(payload.provider_name, 'open_library_work');
          assert.equal(payload.provider_work_id, '81001W');
          assert.equal(payload.canonical_defaults.title, 'Paper Observatory');
          assert.equal(payload.canonical_defaults.creator, 'A. Reader');
          return body({ title_id: 'book-canonical-id' });
        });
      }
      if (url.hostname === 'api.rawg.io') {
        if (path === '/api/games') return body({ results: [
          { id: 72001, name: 'Fixture Game', released: '2002-12-23' },
          { id: 72002, name: 'Fixture Game Remastered', released: '2022-12-23' },
          { id: 0, name: 'Invalid record' },
          ...(rawgAmbiguous ? [{ id: 72003, name: 'Fixture Game Remastered', released: '2022-12-24' }] : []),
        ] });
        if (path === '/api/games/72002') return body({
          id: rawgDifferentRecord ? 72001 : 72002,
          name: 'Fixture Game Remastered', released: '2022-12-23',
          description_raw: 'A game synopsis', background_image: 'https://media.rawg.io/media/fixture.jpg',
          platforms: [{ platform: { name: 'PC' } }, { platform: { name: 'Switch' } }],
        });
      }
      if (url.hostname === 'www.googleapis.com' && path === '/books/v1/volumes') return body({ items: [{
        id: 'fixture-volume', volumeInfo: { title: 'Missing Book Synopsis', publishedDate: '2020', description: 'A book synopsis' },
      }] });
      if (url.hostname === 'openlibrary.org') {
        if (bookStatus !== 200) return body({}, bookStatus);
        if (path === '/search.json') return body({ docs: [
          { key: '/works/OL81001W', title: 'Paper Observatory', author_name: ['A. Reader'] },
          { key: '/works/OL81002W', title: 'Paper Observatory', author_name: ['B. Reader'] },
          { key: '/books/OL81001M', title: 'Paper Observatory, collector edition' },
          { title: 'No work ID' },
        ] });
        if (path === '/works/OL81001W.json') return body({
          key: '/works/OL81001W', title: 'Paper Observatory',
          authors: [{ author: { key: '/authors/OL81000A' } }],
          description: { value: 'A work synopsis' }, covers: [7123],
        });
        if (path === '/authors/OL81000A.json') return body({ key: '/authors/OL81000A', name: 'A. Reader' });
      }
      if (url.hostname === 'api.themoviedb.org') return body({ results: [] });
      throw new Error(`Unexpected mock request ${request.method} ${path}`);
    }) as typeof fetch;

    for (const [index, handler] of handlers.entries()) {
      const send = (body: object) => handler(new Request('https://edge.example.invalid', {
        method: 'POST',
        headers: { Authorization: 'Bearer synthetic-token', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }));
      const routes = [
        { draft: { type: 'film', title: 'Synthetic Work', year: 2020 } },
        { enrich_section: 'screen', collection_id: 'collection' },
        { media_item_id: 'item' },
        { media_item_id: 'item', candidate: { details: { description: 'New synopsis' } }, choose_url: 'https://example.invalid/poster.jpg' },
        ...(index === 0 ? [{ screen_title_query: 'Synthetic Work' }, { screen_title_match: { type: 'film', tmdb_id: 55 } }, { book_title_query: 'Paper Observatory' }, { book_title_match: '81001W' }, { game_title_query: 'Fixture Game' }, { game_title_match: '72002' }] : []),
      ];
      signedIn = false;
      requests.length = 0;
      assert.equal((await send(routes[0])).status, 401);
      assert.deepEqual(requests, ['/auth/v1/user']);
      signedIn = true;
      for (const inactive of unavailableProfiles) {
        profile = inactive;
        for (const route of routes) {
          requests.length = 0;
          assert.equal((await send(route)).status, 403);
          assert.deepEqual(requests, ['/auth/v1/user', '/rest/v1/profiles']);
        }
      }

      profile = active;
      for (const removed of ['item', 'library']) {
        binned = removed === 'item';
        removedLibrary = removed === 'library';
        requests.length = 0;
        assert.equal((await send(routes[3])).status, 404);
        assert(!requests.some((path) => path.includes('/rpc/') || path.includes('/search/')));
      }
      binned = removedLibrary = false;

      owner = 'someone-else';
      requests.length = 0;
      assert.equal((await send(routes[1])).status, 403);
      assert.equal((await send(routes[2])).status, 403);
      assert(!requests.some((path) => path.includes('/rpc/') || path.includes('/search/')));

      owner = 'caller';
      effectiveUnavailable = true;
      requests.length = 0;
      assert.equal((await send(routes[3])).status, 500);
      assert(!requests.some((path) => path.includes('save_') || path.includes('/search/')));
      effectiveUnavailable = false;
      if (index === 0) {
        const query = { book_title_query: 'Paper Observatory' };
        const match = { book_title_match: '81001W' };
        bookGateDenied = true;
        requests.length = 0;
        assert.equal((await send(query)).status, 403);
        assert(!requests.includes('/search.json'));
        bookGateDenied = false;
        const search = await (await send(query)).json();
        assert.deepEqual(search.matches.map((row: { book_work_id: string }) => row.book_work_id), ['81001W', '81002W']);
        assert.equal((await send({ book_title_match: '81001M' })).status, 400);
        bookStatus = 503;
        assert.equal((await send(match)).status, 503);
        bookStatus = 404;
        assert.equal((await send(match)).status, 404);
        assert(!requests.includes('/rest/v1/rpc/ensure_provider_canonical_title'));
        bookStatus = 200;
        const selected = await (await send(match)).json();
        assert.equal(selected.match.canonical_title_id, 'book-canonical-id');
        assert.equal(selected.match.book_work_id, '81001W');
      }
      if (index === 0) {
        const games = await (await send({ game_title_query: 'Fixture Game' })).json();
        assert.deepEqual(games.matches.map((row: { rawg_game_id: string }) => row.rawg_game_id), ['72001', '72002']);
        assert.equal((await send({ game_title_match: '072002' })).status, 400);
        requests.length = 0;
        rawgDifferentRecord = true;
        assert.equal((await send({ game_title_match: '72002' })).status, 503);
        assert(!requests.includes('/rest/v1/rpc/ensure_provider_canonical_title'));
        rawgDifferentRecord = false;
        const game = await (await send({ game_title_match: '72002' })).json();
        assert.equal(game.match.canonical_title_id, 'game-canonical-id');
        assert.equal(game.match.rawg_game_id, '72002');

        const complete = { year: 2022, creator: 'Fixture', description: 'Complete', genres: ['Adventure'] };
        batchEntries = [
          ...Array.from({ length: 50 }, (_, id) => ({
            ...complete, id: 'complete-game-' + id, type: 'game', title: 'Complete game', platforms: ['PC'],
          })),
          { ...complete, id: 'selected-game', type: 'game', title: 'Selected game', external_ids: { rawg_game: '72002' } },
          { ...complete, id: 'incomplete-game', type: 'game', title: 'Fixture Game Remastered', description: null, platforms: ['PC'] },
        ];
        const gameBatch = { enrich_section: 'game', collection_id: 'collection' };
        requests.length = 0;
        batchChanges.length = 0;
        const reviewed = await (await send(gameBatch)).json();
        assert.equal(reviewed.reviewed, 1);
        assert.equal(reviewed.enriched, 1);
        assert.deepEqual(requests.filter((path) => path.startsWith('/api/games')), ['/api/games', '/api/games/72002']);
        assert.deepEqual(batchChanges, [{
          target_media_item_id: 'incomplete-game', changes: { description: 'A game synopsis' }, catalogue_preview: false,
        }]);

        rawgAmbiguous = true;
        requests.length = 0;
        const ambiguous = await (await send(gameBatch)).json();
        assert.equal(ambiguous.enriched, 0);
        assert.deepEqual(requests.filter((path) => path.startsWith('/api/games')), ['/api/games']);
        rawgAmbiguous = false;
        batchEntries[batchEntries.length - 1].year = 2002;
        requests.length = 0;
        const wrongYear = await (await send(gameBatch)).json();
        assert.equal(wrongYear.enriched, 0);
        assert.deepEqual(requests.filter((path) => path.startsWith('/api/games')), ['/api/games']);

        batchEntries = [
          ...Array.from({ length: 50 }, (_, id) => ({
            ...complete, id: 'complete-book-' + id, type: 'book', title: 'Complete book',
          })),
          { ...complete, id: 'selected-book', type: 'book', title: 'Selected book', genres: [], external_ids: { open_library_work: '81001W' } },
          { ...complete, id: 'incomplete-book', type: 'book', title: 'Missing Book Synopsis', year: 2020, description: null },
        ];
        requests.length = 0;
        batchChanges.length = 0;
        const books = await (await send({ enrich_section: 'book', collection_id: 'collection' })).json();
        assert.equal(books.reviewed, 1);
        assert.equal(books.enriched, 1);
        assert.deepEqual(requests.filter((path) => path === '/books/v1/volumes' || path.startsWith('/works/')), ['/books/v1/volumes']);
        assert.deepEqual(batchChanges, [{
          target_media_item_id: 'incomplete-book', changes: { description: 'A book synopsis' }, catalogue_preview: false,
        }]);
        batchEntries = null;
      }
      requests.length = 0;
      const exactGame = await send({ draft: { type: 'game', title: 'Custom title', year: 2022, rawg_game_id: '72002' } });
      assert.equal(exactGame.status, 200);
      const gameCandidate = (await exactGame.json()).candidates[0];
      assert.equal(gameCandidate.id, '72002');
      assert.equal(gameCandidate.details?.platforms, undefined);
      assert(requests.includes('/api/games/72002') && !requests.includes('/api/games'));
      requests.length = 0;
      const exactDraft = await send({ draft: { type: 'book', title: 'Personal title', year: 2000, book_work_id: '81001W' } });
      assert.equal(exactDraft.status, 200);
      assert.equal((await exactDraft.json()).candidates[0].id, '81001W');
      assert(requests.includes('/works/OL81001W.json'));
      assert(!requests.includes('/search.json') && !requests.includes('/books/v1/volumes'));
      if (index === 1) {
        requests.length = 0;
        assert.equal((await send({ media_item_id: 'item', choose_url: 'http://example.invalid/poster.jpg' })).status, 400);
        assert(!requests.some((path) => path.includes('save_')));
      }
      requests.length = 0;
      assert.equal((await send(routes[2])).status, 200);
      assert(requests.some((path) => path.includes('/search/')));

      owner = 'someone-else';
      contributor = true;
      requests.length = 0;
      assert.equal((await send(routes[2])).status, 200);
      assert(requests.includes('/rest/v1/rpc/collaborative_media_membership_is_valid'));
      assert(requests.some((path) => path.includes('/search/')));
      contributor = false;
    }
    assert.equal(handlers.length, 2);
  } finally {
    Deno.serve = originalServe;
    globalThis.fetch = originalFetch;
    for (const [key, value] of priorSettings) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
});
