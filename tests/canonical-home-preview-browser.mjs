// Run with Node and Playwright. MEDIA_ROOM_CHROMIUM can point to system Chromium.
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const { chromium } = await import(process.env.MEDIA_ROOM_PLAYWRIGHT_MODULE || 'playwright');
const fixturePath = '/canonical-home-preview-test';
const fixtureModule = '/canonical-home-preview-fixture.jsx';
const server = await createServer({
  server: { host: '127.0.0.1', port: 4175, strictPort: true },
  plugins: [{
    name: 'canonical-home-preview-fixture',
    enforce: 'pre',
    transform(code, id) {
      if (id.endsWith('/src/App.jsx')) return code + '\nexport { AddMediaDialog, EditMediaDialog, ConfirmDialog };';
    },
    configureServer(vite) {
      vite.middlewares.use(async (request, response, next) => {
        if (request.url !== fixturePath) return next();
        const html = await vite.transformIndexHtml(fixturePath,
          `<!doctype html><meta name="viewport" content="width=device-width"><main id="fixture"></main>
           <script type="module" src="${fixtureModule}"></script>`);
        response.setHeader('Content-Type', 'text/html');
        response.end(html);
      });
    },
    resolveId(id) {
      if (id === fixtureModule) return id;
    },
    load(id) {
      if (id !== fixtureModule) return;
      return `
        import { createElement, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { useHomeSection } from '/src/use-home-section.js';
        import HomeFeaturesDialog from '/src/HomeFeaturesDialog.jsx';
        import { ClubActivity } from '/src/ClubHomeSections.jsx';
        import { AddMediaDialog, EditMediaDialog, ConfirmDialog } from '/src/App.jsx';
        function Fixture() {
          const [activityRows, setActivityRows] = useState([
            { id: 'own-event', actor_id: 'fixture-user', member_name: 'Me', activity_type: 'played',
              occurred_on: null, can_clear_date: true, recorded_at: '2026-12-20T00:00:00Z',
              media: { title: 'My Game', type: 'game' } },
            { id: 'peer-event', actor_id: 'peer', member_name: 'Peer', activity_type: 'watched',
              occurred_on: '2026-12-19', recorded_at: '2026-12-20T00:00:00Z',
              media: { title: 'Their Film', type: 'film' } },
          ]);
          const [clubId, setClubId] = useState('first-club');
          const [renderCount, setRenderCount] = useState(0);
          const [ratingSaved, setRatingSaved] = useState(null);
          const [addType, setAddType] = useState(null);
          const [savedItem, setSavedItem] = useState(null);
          const [confirmOpen, setConfirmOpen] = useState(false);
          const [removed, setRemoved] = useState(false);
          const scope = { clubId, token: 'preview-fixture', active: true, enabled: true, identityPreview: true };
          const catalogue = useHomeSection('get_home_shelf_catalogue', { ...scope, preview: true });
          const christmas = useHomeSection('get_christmas_shelf', scope);
          const activity = useHomeSection('get_club_activity', { ...scope, preview: false });
          const favourites = useHomeSection('get_club_favourites', { ...scope, preview: true });
          if (addType) return createElement(AddMediaDialog, {
            key: addType,
            accessToken: 'preview-fixture', section: addType, canonicalTitlesAvailable: true,
            shelves: [{ shelf_id: 'fixture-shelf', name: 'Fixture shelf' }],
            initialShelfIds: ['fixture-shelf'], onClose: () => setAddType(null),
            onSave: async (item) => { setSavedItem(item); setAddType(null); },
          });
          return createElement('section', null,
            createElement('button', { onClick: () => setRenderCount(renderCount + 1) }, 'Render ' + renderCount),
            createElement('button', { onClick: () => setClubId('second-club') }, 'Switch club'),
            createElement('button', { onClick: () => setAddType('book') }, 'Add fixture book'),
            createElement('button', { onClick: () => setAddType('game') }, 'Add fixture game'),
            createElement('button', { onClick: () => setConfirmOpen(true) }, 'Ask about Watchlist'),
            removed ? createElement('output', null, 'Membership removed') : null,
            confirmOpen ? createElement(ConfirmDialog, {
              title: 'Remove from Watchlist?', message: 'This title has been logged.',
              confirmLabel: 'Remove from Watchlist', cancelLabel: 'Keep in Watchlist',
              onClose: () => setConfirmOpen(false), onConfirm: async () => setRemoved(true),
            }) : null,
            savedItem ? createElement('pre', { 'data-testid': 'saved-item' }, JSON.stringify(savedItem)) : null,
            ...[catalogue, christmas, activity, favourites].map(({ rows, status }, index) =>
              createElement('output', { key: index }, rows?.[0]?.title || status)),
            createElement(ClubActivity, {
              activity: { rows: activityRows, status: 'ready', reload: () => {}, update: (fn) => setActivityRows(fn) },
              viewerId: 'fixture-user', accessToken: 'preview-fixture', onOpen: () => {},
              Poster: (props) => createElement('img', props), posterUrl: (url) => url,
            }),
            createElement(HomeFeaturesDialog, {
              settings: { permanent: {}, live: {}, preview: {}, enabled: () => false },
              Button: ({ icon, children, ...props }) => createElement('button', props, children),
            }),
            createElement(EditMediaDialog, {
              item: { database_id: 'rating-fixture', title: 'Rating Fixture', type: 'film', star_rating: 4.5 },
              canonicalTitlesAvailable: true,
              onLoadVersionContext: async () => ({ scope: 'owner', has_rating_conflict: true }),
              onSaveDetails: async () => { throw new Error('Unexpected descriptive edit'); },
              onSaveRating: async (rating) => setRatingSaved(rating),
              onClose: () => {},
            }),
            ratingSaved === null ? null : createElement('p', null, 'Rating saved: ' + ratingSaved));
        }
        createRoot(document.getElementById('fixture')).render(createElement(Fixture));
      `;
    },
  }],
});
await server.listen();
try {
  const browser = await chromium.launch({ executablePath: process.env.MEDIA_ROOM_CHROMIUM });
  try {
    for (const width of [1440, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 860 } });
      const calls = [];
      let bookExactAttempts = 0;
      const book = {
        title_id: 'fixture-book', media_type: 'book', defaults: { title: 'Paper Observatory', creator: 'B. Reader' },
        identities: [{ provider: 'open_library_work', work_id: '81002W' }],
      };
      const rawgGame = {
        title_id: 'remaster-game', media_type: 'game', defaults: { title: 'Fixture Game Remastered', year: 2022 },
        identities: [{ provider: 'rawg', work_id: '72002' }],
      };
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.hostname === '127.0.0.1') return route.continue();
        if (url.pathname === '/functions/v1/enrich-details') {
          const args = route.request().postDataJSON();
          if (args.book_title_query) return route.fulfill({ json: { matches: [
            { book_work_id: '81001W', type: 'book', title: 'Paper Observatory', creator: 'A. Reader' },
            { book_work_id: '81002W', type: 'book', title: 'Paper Observatory', creator: 'B. Reader' },
          ] } });
          if (args.game_title_query) return route.fulfill({ json: { matches: [
            { rawg_game_id: '72001', type: 'game', title: 'Fixture Game', year: 2002, platforms: ['PC'] },
            { rawg_game_id: '72002', type: 'game', title: 'Fixture Game Remastered', year: 2022, platforms: ['PC', 'Switch'] },
          ] } });
          if (args.game_title_match) {
            assert.equal(args.game_title_match, '72002');
            return route.fulfill({ json: { match: { type: 'game', rawg_game_id: '72002', canonical_title_id: rawgGame.title_id } } });
          }
          assert.equal(args.book_title_match, '81002W');
          bookExactAttempts += 1;
          return bookExactAttempts === 1
            ? route.fulfill({ status: 503, json: { error: 'Try again.' } })
            : route.fulfill({ json: { match: { type: 'book', book_work_id: '81002W', canonical_title_id: book.title_id } } });
        }
        if (!url.pathname.startsWith('/rest/v1/rpc/')) return route.abort();
        const rpc = url.pathname.split('/').at(-1);
        const args = route.request().postDataJSON();
        if (rpc === 'manage_activity_event') {
          assert.equal(args.target_event_id, 'own-event');
          return route.fulfill({ json: { id: 'own-event' } });
        }
        if (rpc === 'search_canonical_titles') {
          if (args.target_types[0] === 'book') return route.fulfill({ json: [] });
          assert.deepEqual(args.target_types, ['game']);
          return route.fulfill({ json: [
            { title_id: 'original-game', media_type: 'game', defaults: { title: 'Fixture Game', year: 2002 } },
          ] });
        }
        if (rpc === 'get_canonical_title_for_viewer') {
          if (args.target_title_id === rawgGame.title_id) return route.fulfill({ json: rawgGame });
          assert.equal(args.target_title_id, book.title_id);
          return route.fulfill({ json: book });
        }
        calls.push({ rpc, args });
        return route.fulfill({ json: [{ title: `${args.target_club_id} ${rpc}` }] });
      });
      try {
        await page.goto(`http://127.0.0.1:4175${fixturePath}`);
        await page.getByText('first-club get_club_favourites').waitFor();
        for (let count = 0; count < 5; count += 1) {
          await page.getByRole('button', { name: `Render ${count}` }).click();
        }
        assert.equal(await page.locator('output').count(), 4);
        assert.equal(await page.getByText(/^first-club /).count(), 4);
        assert.equal(calls.length, 4);
        await page.getByRole('button', { name: 'Switch club' }).click();
        await page.getByText('second-club get_club_favourites').waitFor();
        assert.equal(await page.getByText(/^second-club /).count(), 4);
        assert.equal(calls.length, 8);
        for (const { rpc, args } of calls) {
          assert.equal(args.identity_preview, true);
          assert.equal(args.device_preview, {
            get_home_shelf_catalogue: true, get_christmas_shelf: undefined,
            get_club_activity: false, get_club_favourites: true,
          }[rpc]);
        }
        await page.getByRole('button', { name: 'Edit activity', exact: true }).click();
        assert.equal(await page.getByRole('button', { name: 'Edit activity for Their Film' }).count(), 0);
        await page.getByRole('button', { name: 'Edit activity for My Game' }).click();
        await page.getByRole('dialog', { name: 'Edit activity' }).getByRole('combobox').selectOption('completed');
        await page.getByRole('dialog', { name: 'Edit activity' }).getByRole('button', { name: 'Save changes' }).click();
        await page.getByText('Me · Completed').waitFor();
        await page.getByRole('button', { name: 'Delete activity for My Game' }).click();
        await page.getByText('This removes the activity record. The media item and shelf memberships stay in your collection.').waitFor();
        await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
        await page.getByRole('button', { name: 'Delete activity for My Game' }).click();
        await page.getByRole('button', { name: 'Delete activity', exact: true }).click();
        await page.getByText('My Game').waitFor({ state: 'hidden' });
        await page.getByText('Their Film').waitFor();
        await page.getByText('Publish Canonical Titles to release this feature.').waitFor();
        await page.getByText(/Unresolved legacy rating differences/).waitFor();
        await page.getByRole('button', { name: 'Save Changes' }).click();
        await page.getByText('Rating saved: 4.5').waitFor();
        const cached = await page.evaluate(async () => {
          const { readCachedSection, replaceCachedAccountSnapshot, writeCachedSnapshot } = await import('/src/section-cache.js');
          const library = { accountScope: 'cache-fixture', collectionId: 'collection', libraryId: 'library' };
          const watchlist = { accountScope: library.accountScope, scope: 'main-watchlist:club', collectionId: 'main-watchlist', section: 'screen' };
          const snapshot = {
            storage: 'supabase', collectionId: library.collectionId,
            loadedLibraries: ['library'], detailedLibraries: ['library'], detailedSections: ['screen'],
            media: [{ type: 'film', title: 'Example', library_id: 'library', description: 'Reload from the server' }],
          };
          await writeCachedSnapshot(library, snapshot);
          const original = await readCachedSection(library);
          const pending = writeCachedSnapshot(library, snapshot);
          const replacement = replaceCachedAccountSnapshot(watchlist, {
            ...snapshot, collectionId: watchlist.collectionId, loadedLibraries: [], loadedSections: ['screen'],
          });
          await Promise.all([pending, replacement]);
          return [original.snapshot, await readCachedSection(library), await readCachedSection(watchlist)];
        });
        assert.deepEqual(cached[0].detailedLibraries, []);
        assert.equal(cached[0].media[0].details_loaded, false);
        assert.equal(cached[0].media[0].description, undefined);
        assert.equal(cached[1], null);
        assert.equal(cached[2]?.snapshot?.collectionId, 'main-watchlist');
        await page.getByRole('button', { name: 'Add fixture book' }).click();
        await page.getByLabel('Name').fill('Paper Observatory');
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        const work = page.getByRole('button', { name: /Paper Observatory.*B\. Reader/ });
        await work.click();
        await page.getByRole('alert').getByText('Try again.').waitFor();
        await work.click();
        await page.getByLabel('Selected title').waitFor();
        await page.getByLabel('Name').fill('My Observatory');
        await page.getByRole('button', { name: 'Add Item', exact: true }).click();
        let saved = JSON.parse(await page.getByTestId('saved-item').textContent());
        assert.equal(saved.title, 'My Observatory');
        assert.equal(saved.canonical_title_id, 'fixture-book');
        assert.equal(saved.external_ids.open_library_work, '81002W');
        assert.equal(bookExactAttempts, 2);

        await page.getByRole('button', { name: 'Add fixture game' }).click();
        await page.getByLabel('Name').fill('Fixture Game');
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        await page.getByRole('button', { name: 'Search RAWG instead' }).click();
        await page.getByRole('button', { name: /Fixture Game Remastered.*PC, Switch/ }).click();
        await page.getByLabel('Selected title').waitFor();
        await page.getByLabel('Name').fill('My Remastered Copy');
        await page.getByRole('button', { name: 'Add Item', exact: true }).click();
        saved = JSON.parse(await page.getByTestId('saved-item').textContent());
        assert.equal(saved.canonical_title_id, 'remaster-game');
        assert.equal(saved.external_ids.rawg_game, '72002');
        assert.equal(saved.title, 'My Remastered Copy');
        assert.deepEqual(saved.platforms, []);
        await page.getByRole('button', { name: 'Add fixture game' }).click();
        await page.getByLabel('Name').fill('Manual Game');
        await page.getByRole('button', { name: 'Add Item', exact: true }).click();
        saved = JSON.parse(await page.getByTestId('saved-item').textContent());
        assert.equal(saved.title, 'Manual Game');
        assert.equal(saved.canonical_title_id, undefined);
        await page.getByRole('button', { name: 'Ask about Watchlist' }).click();
        await page.getByRole('button', { name: 'Keep in Watchlist' }).click();
        assert.equal(await page.getByText('Membership removed').count(), 0);
        await page.getByRole('button', { name: 'Ask about Watchlist' }).click();
        await page.getByRole('button', { name: 'Remove from Watchlist' }).click();
        await page.getByText('Membership removed').waitFor();
        console.log(`Home preview, rating, IndexedDB, and book/game Add Item passed at ${width}px`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
