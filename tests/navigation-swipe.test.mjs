import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  RECENT_LIBRARIES_KEY_PREFIX,
  SHOW_RECENT_LIBRARIES_ON_MOBILE,
  readRecentLibraryIds,
  recentLibrariesKey,
  recordRecentLibrary,
  resolveRecentLibraries,
  updateRecentLibraryIds,
} from '../src/recent-libraries.js';
import { loadCollectionsLibraries } from '../src/supabase-data.js';
import {
  WRAPPED_SWIPE_EXCLUDED_SELECTOR,
  evaluateWrappedSwipe,
  isWrappedMobileSwipeViewport,
  lockWrappedSwipeAxis,
  resolveWrappedSwipeStep,
  shouldIgnoreWrappedSwipeTarget,
} from '../src/wrapped-swipe.js';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

function memoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem(key) { return store.has(key) ? store.get(key) : null; },
    setItem(key, value) { store.set(key, String(value)); },
    dump() { return Object.fromEntries(store); },
  };
}

test('recentLibrariesKey scopes persistence by user and target collection', () => {
  assert.equal(recentLibrariesKey('user-1', 'col-a'), `${RECENT_LIBRARIES_KEY_PREFIX}user-1:col-a`);
  assert.equal(recentLibrariesKey('user-2', 'col-a'), `${RECENT_LIBRARIES_KEY_PREFIX}user-2:col-a`);
  assert.equal(recentLibrariesKey('user-1', 'col-b'), `${RECENT_LIBRARIES_KEY_PREFIX}user-1:col-b`);
  assert.equal(recentLibrariesKey('', 'col-a'), '');
  assert.equal(recentLibrariesKey('user-1', ''), '');
});

test('recent libraries cold start, MRU ordering, deduplication, rename, and deletion handling', () => {
  const libraries = [
    { id: 'lib-film', collectionId: 'col-1', name: 'Film & TV', type: 'screen', protected: true, position: 1000, deleted_at: null },
    { id: 'lib-books', collectionId: 'col-1', name: 'Books', type: 'book', protected: true, position: 2000, deleted_at: null },
    { id: 'lib-games', collectionId: 'col-1', name: 'Video Games', type: 'game', protected: true, position: 3000, deleted_at: null },
    { id: 'lib-anime', collectionId: 'col-1', name: 'Anime', type: 'other', protected: false, position: 4000, deleted_at: null },
  ];

  assert.deepEqual(resolveRecentLibraries(libraries, []).map((lib) => lib.id), ['lib-film', 'lib-books']);
  assert.deepEqual(resolveRecentLibraries([libraries[0]], []).map((lib) => lib.id), ['lib-film']);
  assert.deepEqual(resolveRecentLibraries([], []), []);

  const storage = memoryStorage();
  assert.deepEqual(readRecentLibraryIds('user-a', 'col-1', storage), []);

  assert.deepEqual(recordRecentLibrary('user-a', 'col-1', 'lib-anime', storage), ['lib-anime']);
  assert.deepEqual(recordRecentLibrary('user-a', 'col-1', 'lib-anime', storage), ['lib-anime']);
  assert.deepEqual(
    resolveRecentLibraries(libraries, readRecentLibraryIds('user-a', 'col-1', storage)).map((lib) => lib.id),
    ['lib-anime', 'lib-film'],
  );

  assert.deepEqual(recordRecentLibrary('user-a', 'col-1', 'lib-games', storage), ['lib-games', 'lib-anime']);
  assert.deepEqual(
    resolveRecentLibraries(libraries, readRecentLibraryIds('user-a', 'col-1', storage)).map((lib) => lib.id),
    ['lib-games', 'lib-anime'],
  );

  assert.deepEqual(recordRecentLibrary('user-a', 'col-1', 'lib-books', storage), ['lib-books', 'lib-games', 'lib-anime']);
  assert.deepEqual(
    resolveRecentLibraries(libraries, readRecentLibraryIds('user-a', 'col-1', storage)).map((lib) => lib.id),
    ['lib-books', 'lib-games'],
  );

  // Revisiting slot 2 promotes it back to slot 1 without duplicating.
  assert.deepEqual(recordRecentLibrary('user-a', 'col-1', 'lib-games', storage), ['lib-games', 'lib-books', 'lib-anime']);
  assert.deepEqual(updateRecentLibraryIds(['lib-games', 'lib-books'], 'lib-games'), ['lib-games', 'lib-books']);

  // Another user and another collection remain isolated.
  assert.deepEqual(readRecentLibraryIds('user-b', 'col-1', storage), []);
  assert.deepEqual(readRecentLibraryIds('user-a', 'col-2', storage), []);
  assert.ok(Object.hasOwn(storage.dump(), 'recentLibraries:user-a:col-1'));

  // Renames reflect live metadata automatically because only IDs are stored.
  const renamed = libraries.map((lib) => lib.id === 'lib-anime' ? { ...lib, name: 'Classic Anime' } : lib);
  recordRecentLibrary('user-a', 'col-1', 'lib-anime', storage);
  assert.deepEqual(
    resolveRecentLibraries(renamed, readRecentLibraryIds('user-a', 'col-1', storage)).map((lib) => lib.name),
    ['Classic Anime', 'Video Games'],
  );

  // Deleted or inaccessible libraries are cleanly filtered out and backfilled.
  const withDeleted = renamed.map((lib) => lib.id === 'lib-anime' ? { ...lib, deleted_at: '2026-12-17T00:00:00Z' } : lib);
  assert.deepEqual(
    resolveRecentLibraries(withDeleted, readRecentLibraryIds('user-a', 'col-1', storage)).map((lib) => lib.id),
    ['lib-games', 'lib-books'],
  );
  const withoutGames = withDeleted.filter((lib) => lib.id !== 'lib-games');
  assert.deepEqual(
    resolveRecentLibraries(withoutGames, readRecentLibraryIds('user-a', 'col-1', storage)).map((lib) => lib.id),
    ['lib-books', 'lib-film'],
  );

  // Malformed storage values fail safely.
  const corrupt = memoryStorage({ 'recentLibraries:user-a:col-1': '{broken' });
  assert.deepEqual(readRecentLibraryIds('user-a', 'col-1', corrupt), []);
});

test('loadCollectionsLibraries batches accessible libraries by collection id', async (t) => {
  assert.deepEqual(await loadCollectionsLibraries({ collectionIds: [] }), {});
  let requestedUrl = '';
  t.mock.method(globalThis, 'fetch', async (url) => {
    requestedUrl = String(url);
    return Response.json([
      { id: 'lib-1', collection_id: 'col-a', name: 'Film & TV', type: 'screen', is_protected: true, position: 1000, item_term_singular: 'Title', item_term_plural: 'Titles', creator_term: 'Director' },
      { id: 'lib-2', collection_id: 'col-a', name: 'Anime', type: 'screen', is_protected: false, position: 4000, item_term_singular: 'Title', item_term_plural: 'Titles', creator_term: 'Director' },
      { id: 'lib-3', collection_id: 'col-b', name: 'Books', type: 'book', is_protected: true, position: 2000, item_term_singular: 'Book', item_term_plural: 'Books', creator_term: 'Author' },
    ]);
  });

  const grouped = await loadCollectionsLibraries({ collectionIds: ['col-a', 'col-b', 'col-a'], fresh: true, accessToken: 'tok' });
  const params = new URL(requestedUrl).searchParams;
  assert.equal(params.get('collection_id'), 'in.(col-a,col-b)');
  assert.equal(params.get('deleted_at'), 'is.null');
  assert.deepEqual(grouped['col-a'].map((row) => row.id), ['lib-1', 'lib-2']);
  assert.deepEqual(grouped['col-b'].map((row) => row.id), ['lib-3']);
});

test('recent library nav is scoped to non-TV web and cleanly toggleable on mobile', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  const tvRoom = await read('src/tv/TvRoom.jsx');
  const tvNav = await read('src/tv/navigation.js');
  const tvCss = await read('src/tv/tv.css');

  assert.equal(typeof SHOW_RECENT_LIBRARIES_ON_MOBILE, 'boolean');
  assert.match(app, /SHOW_RECENT_LIBRARIES_ON_MOBILE/);
  assert.match(app, /if \(tv \|\| sharedMode/);
  assert.match(styles, /\.collection-nav-sublinks\.desktop-only\{display:none\}/);
  assert.doesNotMatch(tvRoom, /recent-libraries|collection-nav-sublinks/);
  assert.doesNotMatch(tvNav, /recent-libraries|recentLibraries/);
  assert.doesNotMatch(tvCss, /collection-nav-sublink/);
});

test('Wrapped swipe steps navigate scenes and cross chapter boundaries seamlessly', () => {
  const counts = { personal: 4, club: 3, explorer: 0, yearbook: 0 };

  assert.deepEqual(resolveWrappedSwipeStep({ view: 'personal', positions: { personal: 0, club: 0 }, sceneCounts: counts }, 'next'), { view: 'personal', position: 1 });
  assert.deepEqual(resolveWrappedSwipeStep({ view: 'personal', positions: { personal: 0, club: 0 }, sceneCounts: counts }, 'prev'), null);
  assert.deepEqual(resolveWrappedSwipeStep({ view: 'personal', positions: { personal: 3, club: 2 }, sceneCounts: counts }, 'next'), { view: 'club', position: 0 });
  assert.deepEqual(resolveWrappedSwipeStep({ view: 'club', positions: { personal: 0, club: 0 }, sceneCounts: counts }, 'prev'), { view: 'personal', position: 3 });
  assert.deepEqual(resolveWrappedSwipeStep({ view: 'club', positions: { personal: 3, club: 2 }, sceneCounts: counts }, 'next'), { view: 'explorer', position: null });
  assert.deepEqual(resolveWrappedSwipeStep({ view: 'explorer', positions: { personal: 0, club: 0 }, sceneCounts: counts }, 'prev'), { view: 'club', position: 2 });
  assert.deepEqual(resolveWrappedSwipeStep({ view: 'explorer', positions: { personal: 0, club: 0 }, sceneCounts: counts }, 'next'), { view: 'yearbook', position: null });
  assert.deepEqual(resolveWrappedSwipeStep({ view: 'yearbook', positions: { personal: 0, club: 0 }, sceneCounts: counts }, 'prev'), { view: 'explorer', position: null });
  assert.deepEqual(resolveWrappedSwipeStep({ view: 'yearbook', positions: { personal: 0, club: 0 }, sceneCounts: counts }, 'next'), null);
  assert.equal(resolveWrappedSwipeStep({ view: 'landing', positions: { personal: 0, club: 0 }, sceneCounts: counts }, 'next'), null);
  assert.equal(resolveWrappedSwipeStep({ view: 'archive', positions: { personal: 0, club: 0 }, sceneCounts: counts }, 'next'), null);
});

test('Wrapped swipe gesture thresholds ignore vertical scrolls, short jitters, and scrollable shelves/charts', () => {
  assert.equal(lockWrappedSwipeAxis(4, 3), null);
  assert.equal(lockWrappedSwipeAxis(-18, 4), 'horizontal');
  assert.equal(lockWrappedSwipeAxis(8, -24), 'vertical');

  assert.equal(evaluateWrappedSwipe({ dx: -72, dy: 10, lockedAxis: 'horizontal' }), 'next');
  assert.equal(evaluateWrappedSwipe({ dx: 72, dy: -12, lockedAxis: 'horizontal' }), 'prev');
  assert.equal(evaluateWrappedSwipe({ dx: -32, dy: 0, lockedAxis: 'horizontal' }), null);
  assert.equal(evaluateWrappedSwipe({ dx: -80, dy: 130, lockedAxis: 'horizontal' }), null);
  assert.equal(evaluateWrappedSwipe({ dx: -65, dy: 50, lockedAxis: null }), null);
  assert.equal(evaluateWrappedSwipe({ dx: -100, dy: 10, lockedAxis: 'vertical' }), null);

  for (const selector of ['.poster-track', '.wrapped-timeline', '.wrapped-columns-scroll', '.wrapped-table-scroll', '.wrapped-calendar', '.wrapped-bars', '.wrapped-donut']) {
    assert.ok(WRAPPED_SWIPE_EXCLUDED_SELECTOR.includes(selector));
  }

  const fakeElement = ({ matched = false, scrollWidth = 100, clientWidth = 100, parentElement = null } = {}) => ({
    nodeType: 1,
    scrollWidth,
    clientWidth,
    parentElement,
    closest(selector) {
      return matched && selector === WRAPPED_SWIPE_EXCLUDED_SELECTOR ? this : null;
    },
  });

  const roomBoundary = fakeElement({ scrollWidth: 600, clientWidth: 390 });
  const shelfPoster = fakeElement({ matched: true, parentElement: roomBoundary });
  assert.equal(shouldIgnoreWrappedSwipeTarget(shelfPoster, roomBoundary), true);

  const customCarousel = fakeElement({ scrollWidth: 720, clientWidth: 320, parentElement: roomBoundary });
  const carouselCard = fakeElement({ parentElement: customCarousel });
  assert.equal(
    shouldIgnoreWrappedSwipeTarget(carouselCard, roomBoundary, (el) => ({ overflowX: el === customCarousel ? 'auto' : 'visible' })),
    true,
  );

  const sceneHeading = fakeElement({ parentElement: roomBoundary });
  assert.equal(
    shouldIgnoreWrappedSwipeTarget(sceneHeading, roomBoundary, () => ({ overflowX: 'visible' })),
    false,
  );
});

test('Wrapped swipe stays mobile-only, applies across editions, and respects reduced motion', async () => {
  assert.equal(isWrappedMobileSwipeViewport(() => ({ matches: true })), true);
  assert.equal(isWrappedMobileSwipeViewport(() => ({ matches: false })), false);

  const wrappedRoom = await read('src/WrappedRoom.jsx');
  const wrappedCss = await read('src/wrapped-room.css');

  assert.match(wrappedRoom, /isWrappedMobileSwipeViewport\(\)/);
  assert.match(wrappedRoom, /shouldIgnoreWrappedSwipeTarget\(event\.target, root\.current\)/);
  assert.match(wrappedRoom, /addEventListener\('touchmove', handleTouchMove, \{ passive: false \}\)/);
  assert.doesNotMatch(wrappedRoom, /!sample\s*&&\s*!archive[\s\S]*handleTouch/);
  assert.match(wrappedCss, /overscroll-behavior-x: contain/);
  assert.match(wrappedCss, /@media \(prefers-reduced-motion: no-preference\)[\s\S]*wrapped-swipe-next[\s\S]*wrapped-swipe-prev/);
});
