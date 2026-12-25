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
        if (binned || removedLibrary) return body({ code: 'PGRST116', message: 'No rows' }, 406);
        return body({
          id: 'item', collection_id: 'collection', type: 'film', title: 'Synthetic Work', year: 2020,
          contributor_id: contributor ? 'caller' : null, contributed_to_shelf_id: contributor ? 'shared-shelf' : null,
        });
      }
      if (path === '/rest/v1/rpc/load_effective_media_items') return effectiveUnavailable
        ? body({ code: '57014', message: 'Timed out' }, 503) : body([{ id: 'item' }]);
      if (path === '/rest/v1/rpc/claim_enrichment_request') return body({ allowed: true });
      if (path === '/rest/v1/rpc/shelf_collaboration_is_active' ||
        path === '/rest/v1/rpc/collaborative_media_membership_is_valid') return body(contributor);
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
        ...(index === 0 ? [{ screen_title_query: 'Synthetic Work' }, { screen_title_match: { type: 'film', tmdb_id: 55 } }] : []),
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
