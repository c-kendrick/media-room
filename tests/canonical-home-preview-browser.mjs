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
      if (id.endsWith('/src/App.jsx')) return code + '\nexport { EditMediaDialog };';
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
        import { EditMediaDialog } from '/src/App.jsx';
        function Fixture() {
          const [clubId, setClubId] = useState('first-club');
          const [renderCount, setRenderCount] = useState(0);
          const [ratingSaved, setRatingSaved] = useState(null);
          const scope = { clubId, token: 'preview-fixture', active: true, enabled: true, identityPreview: true };
          const catalogue = useHomeSection('get_home_shelf_catalogue', { ...scope, preview: true });
          const christmas = useHomeSection('get_christmas_shelf', scope);
          const activity = useHomeSection('get_club_activity', { ...scope, preview: false });
          const favourites = useHomeSection('get_club_favourites', { ...scope, preview: true });
          return createElement('section', null,
            createElement('button', { onClick: () => setRenderCount(renderCount + 1) }, 'Render ' + renderCount),
            createElement('button', { onClick: () => setClubId('second-club') }, 'Switch club'),
            ...[catalogue, christmas, activity, favourites].map(({ rows, status }, index) =>
              createElement('output', { key: index }, rows?.[0]?.title || status)),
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
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.hostname === '127.0.0.1') return route.continue();
        if (!url.pathname.startsWith('/rest/v1/rpc/')) return route.abort();
        const rpc = url.pathname.split('/').at(-1);
        const args = route.request().postDataJSON();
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
        console.log(`Home preview, feature copy, rating confirmation, and IndexedDB passed at ${width}px`);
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
