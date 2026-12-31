import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import './wrapped-refinements.test.mjs';
import './navigation-swipe.test.mjs';
import { buildWatchDemand, buildWatchGroupIdentities } from '../src/watch-demand.js';
import { attachViewerRatingsToSeasonalRows, matchHomeShelves } from '../src/home-shelf-matching.js';
import { presentClubHome } from '../src/home-update.js';
import { applyMatchingStarRating, matchesStarRatings, normalizeStarRating, STAR_RATING_STEPS } from '../src/star-rating.js';
import { processShelfMatchBatch, resolveCanonicalSyncMode } from '../supabase/functions/_shared/refresh-shelf-matches-core.js';
import { processChristmasMetadataBatch } from '../supabase/functions/_shared/refresh-christmas-metadata-core.js';
import {
  clearShelfMatchResume,
  clearShelfMatchResumeForUser,
  formatShelfMatchResumeStatus,
  readShelfMatchResume,
  runShelfMatchRefresh,
  shelfMatchResumeKey,
  writeShelfMatchResume,
} from '../src/shelf-match-refresh.js';
import { applyShelfMemberships, OPTIMISTIC_APPEND_POSITION } from '../src/shelf-membership.js';
import { SECTION_NOTE_COLUMNS, SECTION_NOTE_DEFAULTS } from '../src/section-notes.js';
import { matchesOwnership, OWNERSHIP_FILTER_OPTIONS } from '../src/ownership-filter.js';
import { parseCollectionBackup, validateCollectionBackup } from '../src/backup-import.js';
import { supabaseRequest } from '../src/supabase.js';
import { loadMediaSocial } from '../src/social.js';
import { mediaActivityActions, mediaActivityDate, mediaActivityOriginShelf } from '../src/media-activity.js';
import { matchesMediaFacets } from '../src/media-search.js';
import { directionalTarget, moveShelfItem } from '../src/tv/navigation.js';
import { libraryPosterPages, railPosterPages } from '../src/tv/poster-order.js';
import { createTvLibraryIndex } from '../src/tv/library-index.js';
import { preloadShelfPosters } from '../src/tv/preload-posters.js';
import { collectionSummaryStats } from '../src/collection-stats.js';
import { appSiteUrl, authenticatedProfilePath, selectAuthenticatedProfile, signupRateLimitDetails } from '../src/auth.js';
import { applyMainWatchlistInterest, applyReactionToSnapshot, canonicalReactionWorkKey, mediaReactionIdentity, priorityInterestPresentation, qualifyingInterestCount } from '../src/media-reactions.js';
import { avatarToneClass, clubInitials, collectionOwnerIdentity, personDisplayName, personInitial } from '../src/identity.js';
import {
  buildPriorityStampCounts,
  buildPriorityStampInterests,
  loadCompatibleShelves,
  loadCollectionFromSupabase,
  mapSnapshot,
  mergeSectionSnapshot,
  sortTopmostWatchlistByInterest,
} from '../src/supabase-data.js';
import { completeShelfOrder, enrichSectionDetails, enrichSectionPosters, searchDetailCandidates, searchDraftEnrichment, searchPosterCandidates } from '../src/media-write.js';
import { enrichmentCooldownRemaining, formatEnrichmentCooldown } from '../src/enrichment-cooldown.js';
import { canPersistSnapshot, invalidateLibrarySnapshot, librarySnapshot, sectionSnapshot } from '../src/section-cache.js';
import { canonicalSets, createShelfDraft, legacyVisualOrderToCanonical, moveToPosition, pairedShelfSegments, serializeShelfDraft, setShelfDraftDateOrder, sortShelfDraftByStars, validateShelfDraft } from '../src/shelf-order.js';
import { formatLoggedDate, normalizeLoggedDate, parseLoggedDateInput, todayLoggedDate } from '../src/logged-date.js';
import { sortLibraries } from '../src/library-system.js';
import { watchProviderLookup } from '../src/watch-providers.js';
import { indexShelfItems, sortShelfItems } from '../src/media-index.js';
import {
  createPosterObserverManager,
  openingPosterPreloadUrl,
  posterPrefetchMargin,
  POSTER_PREFETCH_MARGIN,
  REDUCED_DATA_POSTER_PREFETCH_MARGIN,
} from '../src/poster-observer.js';
import { watchlistRequestMessage } from '../src/watchlist-requests.js';
import { parseLightweightInline, parseLightweightMarkdown } from '../src/lightweight-markdown.js';
import { bulkImportTerminology, chooseLibrary, copiedShelfName, libraryDefaults, libraryTypeLabel, validateLibraryDraft } from '../src/library-system.js';
import { libraryRequestKey, libraryViewState, ScopedRequestRegistry, selectLibrarySnapshot } from '../src/library-loading.js';
import {
  buildEverythingEverywhereSequence,
  claimFightClubSequence,
  createFightClubSequenceController,
  drawerQuoteFor,
  FIGHT_CLUB_MESSAGES,
  FIGHT_CLUB_SHOWN_COOLDOWN_MS,
  heartTransformationFor,
  matchesEasterEgg,
  normalizeEasterEggTitle,
  persistThenScheduleEasterEgg,
  playDrawerSequence,
  successfulBinToast,
} from '../src/easter-eggs.js';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('web library load uses one complete matching RPC and preserves metadata fallback', async (t) => {
  const collection = { id: 'collection-1', owner_id: 'owner', title: 'Fixture' };
  const screen = { id: 'screen', type: 'screen', name: 'Film and TV', is_protected: true };
  const custom = { id: 'custom', type: 'book', name: 'Reading', is_protected: false };
  const bundle = (library) => ({
    collection, library, libraries: [screen, custom],
    shelves: [{ id: 's1', section: library.type, library_id: library.id, name: 'Shelf' }],
    media: [{ id: 'm1', type: library.type === 'screen' ? 'film' : 'book', title: 'A title' }],
    memberships: [{ shelf_id: 's1', media_item_id: 'm1', position: 5 }],
  });
  const options = { collectionId: collection.id, accessToken: 'fixture-owner', preferLibraryRpc: true, fresh: true };
  let calls = [];
  let fastResponse = 'matching';
  let requested = screen;
  let denied = false;
  t.mock.method(globalThis, 'fetch', async (value, request) => {
    const path = new URL(value).pathname;
    const route = path.split('/').at(-1);
    calls.push(route);
    assert.equal(request.headers.Authorization, 'Bearer fixture-owner');
    if (route === 'collections') return Response.json(denied ? [] : [collection]);
    if (route === 'libraries') return Response.json([screen, custom]);
    if (route !== 'load_collection_library') throw new Error('Unexpected route: ' + route);
    const body = JSON.parse(request.body);
    assert.equal(body.target_collection_id, collection.id);
    if (calls.length !== 1) {
      assert.equal(body.target_library_id, requested.id);
      return Response.json(bundle(requested));
    }
    if (fastResponse === 'unavailable') return Response.json({}, { status: 404 });
    if (fastResponse === 'denied') return Response.json(null, { status: 403 });
    if (fastResponse === 'different') return Response.json(bundle(requested === screen ? custom : screen));
    if (fastResponse === 'incomplete') return Response.json({ ...bundle(requested), memberships: null });
    assert.equal(body.target_library_id, requested === screen ? null : custom.id);
    return Response.json(bundle(requested));
  });

  const fromWeb = await loadCollectionFromSupabase(options);
  assert.deepEqual(calls, ['load_collection_library']);
  assert.equal(fromWeb.selectedLibrary.id, screen.id);
  assert.deepEqual(fromWeb.media[0].lists, ['s1']);

  requested = custom;
  calls = [];
  const customReturn = await loadCollectionFromSupabase({ ...options, libraryId: custom.id });
  assert.deepEqual(calls, ['load_collection_library']);
  assert.equal(customReturn.selectedLibrary.id, custom.id);
  assert.deepEqual(customReturn.loadedSections, ['book']);

  for (const mode of ['unavailable', 'different', 'incomplete']) {
    fastResponse = mode;
    calls = [];
    const fallback = await loadCollectionFromSupabase({ ...options, libraryId: custom.id });
    assert.deepEqual(calls, ['load_collection_library', 'collections', 'libraries', 'load_collection_library']);
    assert.deepEqual(fallback, customReturn);
  }

  calls = [];
  const standard = await loadCollectionFromSupabase({ ...options, libraryId: custom.id, preferLibraryRpc: false });
  assert.deepEqual(calls, ['collections', 'libraries', 'load_collection_library']);
  assert.deepEqual(standard, customReturn);

  calls = [];
  denied = true;
  fastResponse = 'denied';
  assert.equal(await loadCollectionFromSupabase(options), null);
  assert.deepEqual(calls, ['load_collection_library', 'collections']);
});

test('custom library helpers provide deterministic defaults, routing, validation, and copy names', () => {
  assert.deepEqual(libraryDefaults('other'), {
    label: 'Other',
    singular: 'Item',
    plural: 'Items',
    creator: 'Creator',
    mediaTypes: ['other'],
  });
  assert.equal(libraryTypeLabel('other'), 'Other');
  assert.equal(libraryTypeLabel('unknown'), 'Other');
  const libraries = [
    { id: 'custom', name: 'Anime', type: 'screen', protected: false, position: 40 },
    { id: 'film', name: 'Film & TV', type: 'screen', protected: true, position: 10 },
    { id: 'deleted', name: 'Old', type: 'other', protected: false, position: 1, deleted_at: '2026-01-01' },
  ];
  assert.equal(chooseLibrary(libraries, 'custom', 'film').id, 'custom');
  assert.equal(chooseLibrary(libraries, 'missing', 'custom').id, 'custom');
  assert.equal(chooseLibrary(libraries, 'missing', 'missing').id, 'film');
  assert.equal(copiedShelfName('Favourites', ['Favourites (Copy)', 'favourites (copy 2)']), 'Favourites (Copy 3)');
  assert.equal(validateLibraryDraft({
    name: ' anime ',
    type: 'screen',
    singular: 'Title',
    plural: 'Titles',
    creator: 'Director',
  }, libraries).errors.name, 'Library names must be unique within this collection.');
  assert.equal(validateLibraryDraft({
    name: 'Anime',
    type: 'other',
    singular: 'Item',
    plural: 'Items',
    creator: 'Creator',
  }, libraries, 'custom').valid, true);
  assert.deepEqual(bulkImportTerminology('book', { type: 'book', singular: 'Comic', plural: 'Comics' }), {
    heading: 'Comics',
    singular: 'Comic',
    plural: 'Comics',
  });
  assert.deepEqual(bulkImportTerminology('film', { type: 'screen', singular: 'Anime title', plural: 'Anime titles' }), {
    heading: 'Anime titles (Film)',
    singular: 'Anime title',
    plural: 'Anime titles',
  });
  assert.equal(bulkImportTerminology('television', libraryDefaults('screen')).heading, 'Television');
});

test('custom libraries are migrated non-destructively and shelf transfers stay atomic and scoped', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  const migration = await read('supabase/migrations/20260727010000_custom_libraries.sql');
  const otherType = await read('supabase/migrations/20260727005000_add_other_media_type.sql');
  assert.match(otherType, /alter type public\.media_type add value if not exists 'other'/);
  assert.match(migration, /create table if not exists public\.libraries/);
  assert.match(migration, /create unique index if not exists libraries_active_name_lower_key[\s\S]*lower\(trim\(name\)\)/);
  assert.match(migration, /add column if not exists library_id uuid/);
  assert.match(migration, /alter column library_id set not null/);
  assert.match(migration, /foreign key \(library_id, collection_id\)/);
  assert.match(migration, /create or replace function public\.ensure_default_libraries/);
  assert.match(migration, /create or replace function public\.load_collection_library/);
  assert.match(migration, /create or replace function public\.move_shelf_to_library/);
  assert.match(migration, /create or replace function public\.copy_shelf_to_library/);
  assert.match(migration, /Shelf owner access required/);
  assert.match(migration, /Shelf moves require the same library type/);
  assert.match(migration, /Shelf copies require the same library type/);
  assert.match(migration, /source\.is_required[\s\S]*Protected shelves cannot be moved/);
  assert.match(migration, /false,false,null[\s\S]*returning id into copied_shelf/);
  assert.match(migration, /case when include_private then source\.notes else null end/);
  assert.doesNotMatch(migration, /insert into public\.media_reactions|insert into public\.watchlist_requests/);
  assert.doesNotMatch(app, /updateLibraryRoute|libraryRouteId|searchParams\.set\(['"]library/);
  assert.match(app, /<MediaView key=\{data\.collectionId\}/);
  assert.match(app, /if \(!select\) return snapshot/);
  assert.match(app, /const openBin = \(\) => \{\s*setBinOpen\(true\);\s*setBinLoading\(true\);/);
  assert.match(app, /onLoadLibrary\?\.\(library\.id, \{ select: false \}\)/);
  assert.match(app, /onLoadLibrary\(sourceLibraryId, \{ fresh: true, select: false \}\)/);
  assert.match(app, /const invalidateLibrary = \(libraryId,[\s\S]*invalidateLibrarySnapshot\(current, libraryId\)[\s\S]*deleteCachedSection\(\{ accountScope, collectionId: requestedCollectionId, libraryId \}\)/);
  assert.match(app, /if \(mode === 'move'\) \{\s*onInvalidateLibrary\?\.\(result\.library_id\);[\s\S]*return result;/);
  assert.match(app, /libraries: snapshot\.libraries \|\| \[\]/);
  assert.match(app, /shelf-control-button shelf-add-button library-create-button/);
  assert.match(app, /shelf-action-group shelf-edit-actions library-edit-actions/);
  assert.match(app, /const TypeIcon = library\.type === 'screen' \? Film/);
  assert.match(styles, /\.collection-page \.library-header-controls\{[\s\S]*background:transparent/);
  assert.match(styles, /\.collection-page \.collection-library-heading\{[\s\S]*justify-content:space-between[\s\S]*z-index:2/);
  assert.match(styles, /\.library-title-menu\{[\s\S]*right:0/);
  assert.match(styles, /@media\(max-width:760px\)\{[\s\S]*\.collection-page \.library-header-controls\{[^}]*flex-wrap:nowrap[\s\S]*\.library-create-button\{[\s\S]*font-size:0!important/);
  assert.match(styles, /@media\(max-width:760px\)\{[\s\S]*\.library-create-button\{[\s\S]*height:40px!important[\s\S]*\.library-edit-actions>button\{[^}]*height:40px!important;min-height:40px!important/);
  assert.match(styles, /\.library-editor-dialog[\s\S]*grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\)/);
});

test('lightweight Markdown supports only the approved inline formatting', () => {
  const nodes = parseLightweightInline('***both*** **bold** *italic* ~~gone~~ [site](https://example.com) `code` # heading');
  assert.deepEqual(nodes.map((node) => node.type), [
    'strong-emphasis', 'text', 'strong', 'text', 'emphasis', 'text',
    'strikethrough', 'text', 'link', 'text',
  ]);
  assert.equal(nodes.at(-1).value, ' `code` # heading');
  assert.equal(nodes.find((node) => node.type === 'link').href, 'https://example.com/');
});

test('lightweight Markdown supports bold nested within italic text', () => {
  const nodes = parseLightweightInline('*italic text **italic and bold text***');
  assert.deepEqual(nodes, [{
    type: 'emphasis',
    children: [
      { type: 'text', value: 'italic text ' },
      {
        type: 'strong',
        children: [{ type: 'text', value: 'italic and bold text' }],
      },
    ],
  }]);
});

test('lightweight Markdown recognises approved blocks and paragraph breaks', () => {
  const blocks = parseLightweightMarkdown('First paragraph\ncontinues here\n\n- one\n- two\n\n1. first\n2. second\n\n> quoted');
  assert.deepEqual(blocks.map((block) => block.type), [
    'paragraph', 'bullet-list', 'numbered-list', 'blockquote',
  ]);
  assert.equal(blocks[0].children[0].value, 'First paragraph continues here');
  assert.equal(blocks[1].items.length, 2);
  assert.equal(blocks[2].start, 1);
});

test('lightweight Markdown leaves unsafe links and HTML as inert text', () => {
  const nodes = parseLightweightInline('<img src=x onerror=alert(1)> [bad](javascript:alert(1)) [also bad](http://example.com) ![image](https://example.com/image.jpg)');
  assert.deepEqual(nodes, [{
    type: 'text',
    value: '<img src=x onerror=alert(1)> [bad](javascript:alert(1)) [also bad](http://example.com) ![image](https://example.com/image.jpg)',
  }]);
});

test('Main Watchlist remains Film & TV only', async () => {
  const source = await read('src/supabase-data.js');
  const migration = await read('supabase/migrations/20260713060000_screen_only_main_watchlist.sql');
  assert.match(source, /show_in_main_watchlist: 'eq\.true',[\s\S]*section: 'eq\.screen'/);
  assert.match(migration, /check \(not show_in_main_watchlist or section = 'screen'\)/);
});

test('automatic poster enrichment cannot replace existing artwork', async () => {
  const source = await read('supabase/functions/enrich-poster/index.ts');
  assert.match(source, /!item\.poster_url/);
  assert.match(source, /saveBlankEnrichment\(client, item, \{ poster_url: candidate\.poster_url \}/);
  assert.match(source, /collection\.owner_id !== user\.id && !isAdmin/);
});

test('bulk imports remain owner-only and section constrained', async () => {
  const migration = await read('supabase/migrations/20260713050000_owner_section_bulk_import.sql');
  assert.match(migration, /c\.owner_id = auth\.uid\(\)/);
  assert.match(migration, /Destination shelf does not belong to this collection section/);
});

test('responsive media controls use shrink-safe grids', async () => {
  const styles = await read('src/public.css');
  assert.match(styles, /grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(styles, /\.public-media-command,\.media-search,\.multi-select\{min-width:0/);
});

test('Main Watchlist demand counts each person once across shelves, copies, and stamps', () => {
  const collections = [
    { id: 'collection-a', owner_id: 'person-a', title: "Alex’s Collection" },
    { id: 'collection-b', owner_id: 'person-b', title: "Blair’s Collection" },
  ];
  const media = [
    { id: 'copy-a-1', collection_id: 'collection-a', type: 'movie', title: 'Same Film', year: 2024 },
    { id: 'copy-a-2', collection_id: 'collection-a', type: 'movie', title: ' Same Film ', year: 2024 },
    { id: 'copy-b', collection_id: 'collection-b', type: 'movie', title: 'same film', year: 2024 },
  ];
  const stamps = [
    { media_item_id: 'copy-a-1', user_id: 'person-a' },
    { media_item_id: 'copy-a-2', user_id: 'person-c' },
    { media_item_id: 'copy-b', user_id: 'person-c' },
  ];
  const profiles = ['a', 'b', 'c'].map((suffix) => ({
    id: `person-${suffix}`,
    username: `person-${suffix}`,
    display_name: `Person ${suffix.toUpperCase()}`,
  }));

  const demand = buildWatchDemand(media, collections, stamps, profiles);
  for (const item of media) {
    assert.deepEqual(demand.get(item.id).map((person) => person.id).sort(), ['person-a', 'person-b', 'person-c']);
  }
});

test('Main Watchlist Interest counts each person once across included watchlists and Priority Stamps', () => {
  const media = [
    { id: 'copy-a', collection_id: 'collection-a', type: 'film', title: 'Aliens', year: 1986 },
    { id: 'copy-b', collection_id: 'collection-b', type: 'film', title: 'Aliens', year: 1986 },
    { id: 'copy-c', collection_id: 'collection-c', type: 'film', title: 'Aliens', year: 1986 },
  ];
  const collections = [
    { id: 'collection-a', owner_id: 'user-a', title: 'User A Collection' },
    { id: 'collection-b', owner_id: 'user-b', title: 'User B Collection' },
    { id: 'collection-c', owner_id: 'user-c', title: 'User C Collection' },
  ];
  const profiles = [
    { id: 'user-a', display_name: 'User A' },
    { id: 'user-b', display_name: 'User B' },
    { id: 'user-c', display_name: 'User C' },
  ];
  const includedWatchlistMediaIds = new Set(['copy-a', 'copy-b']);
  const demandFor = (interests, includedIds = includedWatchlistMediaIds) =>
    buildWatchDemand(media, collections, interests, profiles, includedIds).get('copy-a').map((person) => person.id);

  assert.deepEqual(
    demandFor([{ media_item_id: 'copy-c', user_id: 'user-b' }]).sort(),
    ['user-a', 'user-b'],
    'User B being both a virtual and explicit contributor must still count once, without adding copy C’s owner',
  );
  assert.deepEqual(
    demandFor([
      { media_item_id: 'copy-c', user_id: 'user-a' },
      { media_item_id: 'copy-c', user_id: 'user-b' },
    ]).sort(),
    ['user-a', 'user-b'],
    'Priority Stamps from both included-watchlist owners must not increase Interest above two',
  );
  assert.deepEqual(
    demandFor([
      { media_item_id: 'copy-c', user_id: 'user-a' },
      { media_item_id: 'copy-c', user_id: 'user-b' },
      { media_item_id: 'copy-c', user_id: 'user-c' },
    ]).sort(),
    ['user-a', 'user-b', 'user-c'],
    'a third person’s Priority Stamp must increase Interest to three',
  );
  assert.deepEqual(
    demandFor(
      [
        { media_item_id: 'copy-c', user_id: 'user-a' },
        { media_item_id: 'copy-c', user_id: 'user-b' },
        { media_item_id: 'copy-c', user_id: 'user-c' },
      ],
      new Set(['copy-a', 'copy-b', 'copy-c']),
    ).sort(),
    ['user-a', 'user-b', 'user-c'],
    'the third person also including the work in a watchlist must leave Interest at three',
  );
});

test('Main Watchlist Interest uses authoritative Priority Stamp reactions instead of the legacy mirror', () => {
  const media = [
    { id: 'aliens', collection_id: 'collection-a', type: 'film', title: 'Aliens', year: 1986 },
  ];
  const reactions = [
    { user_id: 'user-a', kind: 'priority', work_key: 'film|aliens|1986', state: 'active' },
    { user_id: 'user-b', kind: 'priority', work_key: 'film|aliens|1986', state: 'active' },
    { user_id: 'user-c', kind: 'priority', work_key: 'film|aliens|1986', state: 'active' },
    { user_id: 'user-d', kind: 'like', work_key: 'film|aliens|1986', state: 'active' },
  ];
  const authoritativeInterests = buildPriorityStampInterests(media, reactions);
  const demand = buildWatchDemand(
    media,
    [{ id: 'collection-a', owner_id: 'user-a', title: 'User A Collection' }],
    authoritativeInterests,
    [
      { id: 'user-a', display_name: 'User A' },
      { id: 'user-b', display_name: 'User B' },
      { id: 'user-c', display_name: 'User C' },
    ],
    new Set(['aliens']),
  );

  assert.equal(authoritativeInterests.length, 3);
  assert.equal(demand.get('aliens').length, 3);
});

test('Priority Stamp presentation shows distinct Interest with stamp and watchlist breakdowns', () => {
  const userA = { id: 'user-a', display_name: 'User A' };
  const userB = { id: 'user-b', display_name: 'User B' };
  const userC = { id: 'user-c', display_name: 'User C' };

  assert.deepEqual(
    priorityInterestPresentation({
      interestPeople: [userA, userB, userC],
      priorityPeople: [userA, userB],
      watchlistedPeople: [userA],
    }),
    {
      count: 3,
      detailed: true,
      priorityCount: 2,
      priorityNames: [
        { id: 'user-a', name: 'User A' },
        { id: 'user-b', name: 'User B' },
      ],
      watchlistedNames: [{ id: 'user-a', name: 'User A', muted: true }],
      watchlistedCount: 0,
      tooltip: 'Interest: 3\nPriority Stamps: 2\nUser A\nUser B\n\nWatchlisted: 0\nUser A',
    },
  );
});

test('Interest tooltip orders additional watchlist contributors before muted overlaps', () => {
  const userA = { id: 'user-a', display_name: 'User A' };
  const userB = { id: 'user-b', display_name: 'User B' };
  const userC = { id: 'user-c', display_name: 'User C' };
  const presentation = priorityInterestPresentation({
    interestPeople: [userA, userB, userC],
    priorityPeople: [userA, userB],
    watchlistedPeople: [userA, userC, userB],
  });

  assert.equal(presentation.watchlistedCount, 1);
  assert.deepEqual(
    presentation.watchlistedNames,
    [
      { id: 'user-c', name: 'User C', muted: false },
      { id: 'user-a', name: 'User A', muted: true },
      { id: 'user-b', name: 'User B', muted: true },
    ],
  );
  assert.equal(
    presentation.tooltip,
    'Interest: 3\nPriority Stamps: 2\nUser A\nUser B\n\nWatchlisted: 1\nUser C\nUser A\nUser B',
  );
});

test('one watchlist-only person does not qualify as Interest without a Priority Stamp', () => {
  const userA = { id: 'user-a', display_name: 'User A' };
  const userB = { id: 'user-b', display_name: 'User B' };

  assert.equal(qualifyingInterestCount(1, 0), 0);
  assert.equal(qualifyingInterestCount(1, 1), 1);
  assert.equal(qualifyingInterestCount(2, 0), 2);
  assert.equal(priorityInterestPresentation({
    interestPeople: [{ id: 'user-a' }],
    priorityPeople: [{ id: 'user-a' }],
    watchlistedPeople: [{ id: 'user-a' }],
  }).count, 1);

  const soloWatchlist = priorityInterestPresentation({
    interestPeople: [userA],
    priorityPeople: [],
    watchlistedPeople: [userA],
  });
  assert.equal(soloWatchlist.count, 0);
  assert.equal(soloWatchlist.watchlistedCount, 0);
  assert.deepEqual(soloWatchlist.watchlistedNames, [
    { id: 'user-a', name: 'User A', muted: true },
  ]);

  const sharedWatchlists = priorityInterestPresentation({
    interestPeople: [userA, userB],
    priorityPeople: [],
    watchlistedPeople: [userA, userB],
  });
  assert.equal(sharedWatchlists.count, 2);
  assert.equal(sharedWatchlists.watchlistedCount, 2);
  assert.ok(sharedWatchlists.watchlistedNames.every((person) => !person.muted));
});

test('included personal shelves inherit the same scoped Interest as Main Watchlist', async () => {
  const userA = { id: 'user-a', display_name: 'User A' };
  const userB = { id: 'user-b', display_name: 'User B' };
  const personal = {
    collectionId: 'collection-a',
    mediaShelves: [
      { shelf_id: 'included', showInMainWatchlist: true, deleted_at: null },
      { shelf_id: 'private', showInMainWatchlist: false, deleted_at: null },
    ],
    media: [
      { database_id: 'aliens-a', type: 'film', title: 'Aliens', year: 1986, lists: ['included'], priorities: [userA] },
      { database_id: 'private-a', type: 'film', title: 'Private Film', year: 2026, lists: ['private'], priorities: [] },
    ],
  };
  const mainWatchlist = {
    mainWatchlist: true,
    media: [
      {
        database_id: 'aliens-main',
        type: 'film',
        title: 'Aliens',
        year: 1986,
        watchDemand: [userA, userB],
        watchlistedBy: [userA, userB],
        priorities: [userA],
        demandCount: 2,
      },
    ],
  };
  const enriched = applyMainWatchlistInterest(personal, mainWatchlist);
  const app = await read('src/App.jsx');

  assert.equal(enriched.media[0].demandCount, 2);
  assert.deepEqual(enriched.media[0].watchDemand, [userA, userB]);
  assert.deepEqual(enriched.media[0].interestPriorities, [userA]);
  assert.equal(enriched.media[1], personal.media[1]);
  assert.match(app, /const count = isLike \? people\.length : priorityPresentation\.count/);
  assert.doesNotMatch(app, /showInterestCount/);
});

test('Topmost Watchlist sorts higher Interest first and preserves existing order for ties', () => {
  const media = [
    { id: 'low' },
    { id: 'tie-first' },
    { id: 'high' },
    { id: 'tie-second' },
  ];
  const demand = new Map([
    ['low', [{ id: 'person-a' }]],
    ['tie-first', [{ id: 'person-a' }, { id: 'person-b' }]],
    ['high', [{ id: 'person-a' }, { id: 'person-b' }, { id: 'person-c' }]],
    ['tie-second', [{ id: 'person-b' }, { id: 'person-c' }]],
  ]);

  assert.deepEqual(
    sortTopmostWatchlistByInterest(media, demand).map((item) => item.id),
    ['high', 'tie-first', 'tie-second', 'low'],
  );
});

test('Topmost Watchlist uses Priority Stamps only to break equal-Interest ties', () => {
  const media = [
    { id: 'mixed-three' },
    { id: 'priority-three' },
    { id: 'higher-interest' },
    { id: 'priority-two-first' },
    { id: 'priority-two-second' },
  ];
  const demand = new Map([
    ['mixed-three', ['person-a', 'person-b', 'person-c']],
    ['priority-three', ['person-d', 'person-e', 'person-f']],
    ['higher-interest', ['person-g', 'person-h', 'person-i', 'person-j']],
    ['priority-two-first', ['person-k', 'person-l', 'person-m']],
    ['priority-two-second', ['person-n', 'person-o', 'person-p']],
  ]);
  const priorityStamps = new Map([
    ['mixed-three', 1],
    ['priority-three', 3],
    ['higher-interest', 0],
    ['priority-two-first', 2],
    ['priority-two-second', 2],
  ]);

  assert.deepEqual(
    sortTopmostWatchlistByInterest(media, demand, priorityStamps).map((item) => item.id),
    [
      'higher-interest',
      'priority-three',
      'priority-two-first',
      'priority-two-second',
      'mixed-three',
    ],
  );
});

test('Priority Stamp counts deduplicate people across copies of the same work', () => {
  const media = [
    { id: 'copy-a', type: 'film', title: 'Shared Work', year: 2025 },
    { id: 'copy-b', type: 'film', title: 'Shared Work', year: 2025 },
    { id: 'other', type: 'film', title: 'Other Work', year: 2025 },
  ];
  const counts = buildPriorityStampCounts(media, [
    { media_item_id: 'copy-a', user_id: 'person-a' },
    { media_item_id: 'copy-b', user_id: 'person-a' },
    { media_item_id: 'copy-b', user_id: 'person-b' },
    { media_item_id: 'other', user_id: 'person-c' },
  ]);

  assert.equal(counts.get('copy-a'), 2);
  assert.equal(counts.get('copy-b'), 2);
  assert.equal(counts.get('other'), 1);
});

test('Main Main Watchlist matches title variants and missing years without merging known remakes', () => {
  const collections = [
    { id: 'collection-a', owner_id: 'person-a', title: 'Alex’s Collection' },
    { id: 'collection-b', owner_id: 'person-b', title: 'Blair’s Collection' },
  ];
  const shared = [
    { id: 'godfather-a', collection_id: 'collection-a', type: 'film', title: 'The Godfather', year: 1972 },
    { id: 'godfather-b', collection_id: 'collection-b', type: 'movie', title: 'Godfather!', year: null },
  ];
  const sharedDemand = buildWatchDemand(shared, collections, [], []);
  assert.deepEqual(sharedDemand.get('godfather-a').map((person) => person.id).sort(), ['person-a', 'person-b']);
  assert.deepEqual(sharedDemand.get('godfather-b').map((person) => person.id).sort(), ['person-a', 'person-b']);

  const remakes = [
    { id: 'film-old', collection_id: 'collection-a', type: 'film', title: 'Same Title', year: 1954 },
    { id: 'film-new', collection_id: 'collection-b', type: 'film', title: 'Same Title', year: 2024 },
  ];
  const remakeDemand = buildWatchDemand(remakes, collections, [], []);
  assert.deepEqual(remakeDemand.get('film-old').map((person) => person.id), ['person-a']);
  assert.deepEqual(remakeDemand.get('film-new').map((person) => person.id), ['person-b']);
});

test('the first Main Watchlist interest filter remains a genuine single-stamp filter', async () => {
  const source = await read('src/App.jsx');
  assert.equal(matchesMediaFacets({ priorities: [{}], demandCount: 4 }, { interest: ['1'] }, () => []), true);
  assert.equal(matchesMediaFacets({ priorities: [], demandCount: 1 }, { interest: ['1'] }, () => []), false);
  assert.match(source, /count === '1' \? '1 Stamp'/);
});

test('star ratings use owner-only half-star values from 0.5 through 5', async () => {
  const migration = await read('supabase/migrations/20260713070000_owner_star_ratings.sql');
  const app = await read('src/App.jsx');
  assert.deepEqual(STAR_RATING_STEPS, [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5]);
  assert.equal(normalizeStarRating(4.5), 4.5);
  assert.equal(normalizeStarRating(4.4), null);
  assert.equal(normalizeStarRating(0), null);
  assert.match(migration, /c\.owner_id = auth\.uid\(\)/);
  assert.match(migration, /before update of star_rating/);
  assert.doesNotMatch(app, /Rating \(0–10\)/);
});

test('star rating updates match hearts while remaining scoped to one collection', () => {
  const work = { type: 'film', title: 'The Film', year: 2014 };
  const snapshot = { collectionId: 'a', media: [
    { ...work, collection_id: 'a', star_rating: 4 },
    { ...work, title: 'Film!', collection_id: 'a', star_rating: null },
    { ...work, collection_id: 'b', star_rating: 2 },
    { ...work, collection_id: 'a', year: 2015, star_rating: 3 },
  ] };
  const key = mediaReactionIdentity(work);
  const updated = applyMatchingStarRating(snapshot, 'a', key, () => 4.5);
  assert.deepEqual(updated.media.map((item) => item.star_rating), [4.5, 4.5, 2, 3]);
  assert.deepEqual(applyMatchingStarRating(updated, 'a', key, () => null).media.map((item) => item.star_rating), [null, null, 2, 3]);
  assert.equal(applyMatchingStarRating(snapshot, 'b', key, () => null), snapshot);
});

test('the KM browser icon is included in the Vite document', async () => {
  const document = await read('index.html');
  const styles = await read('src/styles.css');
  const publicStyles = await read('src/public.css');
  const icon = await readFile(new URL('../public/icons/media-room-192.png', import.meta.url));
  assert.match(document, /type="image\/png" sizes="192x192" href="%BASE_URL%icons\/media-room-192\.png"/);
  assert.ok(icon.byteLength > 0);
  assert.match(styles, /@font-face\{font-family:'EB Garamond'/);
  assert.match(styles, /--brand-brown:#6f432f;--brand-serif:'EB Garamond',Garamond/);
  assert.match(styles, /\.brand-mark\{[^}]*color:var\(--brand-brown\)[^}]*font-family:var\(--brand-serif\)/);
  assert.match(styles, /\.brand strong\{[^}]*color:var\(--brand-brown\)[^}]*font-family:var\(--brand-serif\)/);
  assert.match(publicStyles, /\.skeleton-brand-mark\{[^}]*font-family:var\(--brand-serif\)[^}]*color:var\(--brand-brown\)/);
});

test('rating filters match only explicitly selected half-star values', async () => {
  const app = await read('src/App.jsx');
  assert.equal(matchesStarRatings(3.5, ['3', '4']), false);
  assert.equal(matchesStarRatings(4, ['3', '4']), true);
  assert.equal(matchesStarRatings(null, ['3']), false);
  assert.equal(matchesStarRatings(null, []), true);
  assert.match(app, /MultiSelect label="Rating"[\s\S]*STAR_RATING_STEPS/);
  assert.match(app, /label="Film & TV"[\s\S]*label="Rating"[\s\S]*All platforms/);
});

test('shelf membership toggles in the drawer dialog and updates all visible state optimistically', async () => {
  const snapshot = {
    collectionId: 'collection-a',
    media: [{ database_id: 'media-a', lists: ['shelf-a'], list_positions: { 'shelf-a': 4 } }],
  };
  const updated = applyShelfMemberships(snapshot, 'media-a', ['shelf-a', 'shelf-b']);
  assert.deepEqual(updated.media[0].lists, ['shelf-a', 'shelf-b']);
  assert.deepEqual(updated.media[0].list_positions, { 'shelf-a': 4, 'shelf-b': OPTIMISTIC_APPEND_POSITION });
  assert.notEqual(updated, snapshot);

  const app = await read('src/App.jsx');
  assert.match(app, /const toggle = \(shelf\) =>[\s\S]*changeMemberships\(\(\) => onUpdate\(selectedShelfIds, next, shelf\)/);
  assert.match(app, /aria-pressed=\{selectedShelfIds\.includes\(shelf\.shelf_id\)\}/);
  assert.doesNotMatch(app, /disabled=\{shelfBusy\}/);
  assert.doesNotMatch(app, /Edit shelves|SHELF MEMBERSHIP|Save shelves/);
  assert.match(app, /const optimisticData = applyShelfMemberships[\s\S]*setData\(optimisticData\)[\s\S]*replaceMediaShelfMemberships/);
  assert.match(app, /Previous shelves restored/);
});

test('new shelf membership placement preserves earlier positions and keeps dated shelves on their date rules', async () => {
  const { applyShelfMemberships, shelfInsertionPosition } = await import('../src/shelf-membership.js');
  const snapshot = {
    mediaShelves: [{ shelf_id: 'start' }, { shelf_id: 'dated', datedItems: true }],
    media: [{ database_id: 'media', lists: ['kept'], list_positions: { kept: 23 }, logged_on: '2026-01-02' }],
  };
  const next = applyShelfMemberships(snapshot, 'media', ['kept', 'start', 'dated'], 'beginning', '2026-02-01');
  assert.equal(next.media[0].list_positions.kept, 23);
  assert.equal(next.media[0].list_positions.start, -Number.MAX_SAFE_INTEGER);
  assert.equal(next.media[0].list_positions.dated, Number.MAX_SAFE_INTEGER);
  assert.equal(next.media[0].logged_on, '2026-02-01');
  assert.equal(snapshot.media[0].logged_on, '2026-01-02');
  assert.equal(shelfInsertionPosition({ shelf_id: 'start' }, 'end'), Number.MAX_SAFE_INTEGER);
  const migration = await read('supabase/migrations/20261217020000_shelf_placement_and_dates.sql');
  assert.match(migration, /order by s\.id for update/);
  assert.match(migration, /on conflict \(shelf_id, media_item_id\) do nothing/);
  assert.match(migration, /public\.can_manage_collection\(media_row\.collection_id\)/);
});

test('numbered shelf ranks reserve the ownership row for every card', async () => {
  const app = await read('src/App.jsx');
  const layout = await read('src/media-layout.css');
  assert.match(app, /media-owned-tag', !item\.owned && 'is-placeholder'[\s\S]*item\.owned \? 'Owned' : '\\u00a0'/);
  assert.match(layout, /\.media-card-meta \.media-owned-tag\.is-placeholder \{\s*visibility: hidden/);
  assert.match(app, /media-owned-tag[\s\S]*shelfRank !== null[\s\S]*className="shelf-rank"/);
});

test('collection note storage remains compatible while note UI is removed from collections and Main Watchlist', async () => {
  const app = await read('src/App.jsx');
  const data = await read('src/supabase-data.js');
  const migration = await read('supabase/migrations/20260713080000_section_specific_collection_notes.sql');

  assert.deepEqual(SECTION_NOTE_COLUMNS, {
    screen: 'description',
    book: 'book_description',
    game: 'game_description',
  });
  assert.equal(SECTION_NOTE_DEFAULTS.book, 'Books! (You can edit this)');
  assert.equal(SECTION_NOTE_DEFAULTS.game, 'Video Games goes brrr. (You can edit this)');
  assert.match(SECTION_NOTE_DEFAULTS.screen, /It will also be put in the Main Watchlist/);
  assert.doesNotMatch(app, /EditableDescription|collection-note-preview|main-owner-intro/);
  assert.match(data, /owner_note: collection\?\.description \|\| SECTION_NOTE_DEFAULTS\.screen/);
  assert.match(migration, /add column if not exists book_description/);
  assert.match(migration, /add column if not exists game_description/);
});

test('opening Main Watchlist has no redundant All Watchlists tab', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /<MediaView key=\{data\.collectionId\}/);
  assert.match(app, /const \[section, setSection\] = useState\(\(\) => data\.selectedLibrary\?\.type/);
  assert.doesNotMatch(app, />All Watchlists</);
  assert.match(app, /!data\.mainWatchlist && 'collection-library-heading'/);
  assert.match(app, /<LibrarySelector libraries=\{data\.libraries \|\| \[\]\} selectedLibrary=\{currentLibrary\}/);
});

test('collection summary calculations remain valid while summary stats stay out of the collection header', async () => {
  const shelves = [{ shelf_id: 'watch-uuid', name: 'Anything', queueList: true }, { shelf_id: 'owned-uuid', name: 'Watchlist', queueList: false }];
  const items = [
    { lists: ['watch-uuid'], owned: false },
    { lists: ['owned-uuid'], owned: true },
    { lists: ['watch-uuid', 'owned-uuid'], owned: true },
  ];
  assert.deepEqual(collectionSummaryStats(items, shelves, 'screen'), { queued: 2, owned: 2 });
  const app = await read('src/App.jsx');
  assert.doesNotMatch(app, /collectionSummaryStats\(items, shelves, section\)/);
  assert.doesNotMatch(app, /\['watchlist', 'reading_list'\]/);
});

test('personal queue calculations stay data-driven without exposing queue controls in shelf dialogs', async () => {
  const books = [
    { lists: ['reading'], owned: false },
    { lists: ['wishlist'], owned: false },
    { lists: ['current'], owned: false },
  ];
  const shelves = [
    { shelf_id: 'reading', name: 'Anything', queueList: true },
    { shelf_id: 'wishlist', name: 'Reading List', queueList: false },
    { shelf_id: 'current', name: 'Anything Else', queueList: true },
  ];
  assert.deepEqual(collectionSummaryStats(books, shelves, 'book'), { queued: 2, owned: 0 });
  const app = await read('src/App.jsx');
  assert.doesNotMatch(app, /const queueLabel/);
  assert.doesNotMatch(app, /is_queue_list: queueList/);
  assert.doesNotMatch(app, /Items on this shelf count toward|Count this shelf toward/);
  assert.doesNotMatch(await read('src/collection-stats.js'), /watchlist|reading list|backlog|wishlist/i);
});

test('shelves have optional subtitles and branded edit and confirmation dialogs', async () => {
  const app = await read('src/App.jsx');
  const data = await read('src/supabase-data.js');
  const migration = await read('supabase/migrations/20260715010000_shelf_subtitles_and_profile_settings.sql');
  assert.match(app, /function ShelfEditDialog/);
  assert.match(app, /const displaySubtitle = mobileShelfPaging && isMainWatchlist \? ''\s*: mobileShelfPaging && isChristmasShelf \? shelf\.subtitle\?\.replace\([^\n]+\) : shelf\.subtitle;/);
  assert.match(app, /displaySubtitle && <p className="shelf-subtitle">\{displaySubtitle\}<\/p>/);
  assert.match(app, /function ConfirmDialog/);
  assert.doesNotMatch(app, /window\.prompt/);
  assert.match(data, /subtitle: shelf\.subtitle \|\| ''/);
  assert.match(migration, /add column if not exists subtitle text/);
});

test('shelf title and subtitle saves close immediately and update optimistically', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /onSave\(\{[\s\S]*subtitle: cleanedSubtitle \|\| null[\s\S]*\}\); onClose\(\);/);
  assert.match(app, /setOptimisticShelfDetails[\s\S]*updateShelf\(accessToken, shelfId, changes\)\.then/);
  assert.match(app, /Previous details restored/);
});

test('Main Watchlist includes one virtual priority and shared-demand shelf', async () => {
  const data = await read('src/supabase-data.js');
  assert.match(data, /id: 'main-priority-watchlist'/);
  assert.match(data, /id: 'main-priority-watchlist'[\s\S]*owner_name: 'Main'/);
  assert.match(data, /demand\.length < 2/);
  assert.match(data, /interestedIdentities\.has\(identity\)/);
  assert.match(data, /const shelfIds = shelves\.map\(\(shelf\) => shelf\.id\)/);
  assert.match(data, /\.\.\.memberships\.map[\s\S]*\.\.\.interestRows\.map/);
  assert.doesNotMatch(data, /canonicalWatchlistShelves/);
  assert.doesNotMatch(data, /mirroredShelfCount/);
  assert.match(data, /representativeByIdentity/);
  assert.match(data, /sortTopmostWatchlistByInterest\([\s\S]*representativeByIdentity\.values\(\)[\s\S]*demandByMediaId/);
  assert.match(data, /virtual: true/);
});

test('account settings support display name, password, and opt-in admin view', async () => {
  const app = await read('src/App.jsx');
  const auth = await read('src/auth.js');
  const migration = await read('supabase/migrations/20260715010000_shelf_subtitles_and_profile_settings.sql');
  assert.match(app, /View as Admin/);
  assert.match(app, /const isAdmin = isAdminAccount && viewAsAdmin/);
  assert.match(app, /Save Account Settings/);
  assert.match(auth, /rpc\/update_own_display_name/);
  assert.match(auth, /method: 'PUT'[\s\S]*body: \{ password \}/);
  assert.match(migration, /update_own_display_name/);
});

test('display-name updates rename the collection and refresh navigation and stamps', async () => {
  const app = await read('src/App.jsx');
  const migration = await read('supabase/migrations/20260715020000_reading_lists_and_display_names.sql');
  assert.match(migration, /set title = cleaned_name \|\| '’s Collection'/);
  assert.match(app, /const nextCollections = await loadPublicCollections\(\{ fresh: true, accessToken \}\)/);
  assert.match(app, /snapshotCache\.current\.clear\(\)/);
  assert.match(app, /await refresh\(\{ fresh: true, targetCollectionId: data\.collectionId \}\)/);
});

test('search includes descriptions notes and item details everywhere', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /function mediaSearchText\(item\)/);
  for (const field of ['item.description', 'item.notes', 'item.format', 'item.runtime']) assert.match(app, new RegExp(field.replace('.', '\\.')));
  assert.match(app, /!queryLower \|\| mediaSearchText\(item\)\.includes\(queryLower\)/);
  assert.match(app, /active\(data\.media\)\.filter\(\(item\) => mediaSearchText\(item\)\.includes\(normalizedQuery\)\)/);
});

test('reading-list migration marks defaults and future approved accounts', async () => {
  const migration = await read('supabase/migrations/20260715020000_reading_lists_and_display_names.sql');
  assert.match(migration, /add column if not exists is_reading_list boolean/);
  assert.match(migration, /lower\(trim\(name\)\) in \('reading list', 'currently reading'\)/);
  assert.match(migration, /\('book','Reading List',1000,false,true\)/);
  assert.match(migration, /\('book','Currently Reading',2000,false,true\)/);
});

test('navigation and metadata refinements remain present', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  const mediaStyles = await read('src/media-layout.css');
  assert.doesNotMatch(app, /A LIVING LIBRARY|>Refresh</);
  assert.match(app, /<kbd>Ctrl K<\/kbd>/);
  assert.match(app, /navCollapsed/);
  assert.match(styles, /\.nav-collapsed \.workspace\{margin-left:0\}/);
  assert.match(mediaStyles, /\.media-card-meta\s*\{[^}]*font-size: 10px/);
  assert.match(app, /Save Changes/);
});

test('the public sidebar footer is removed and collection tools remain horizontal when space allows', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  assert.doesNotMatch(app, /Public collection|Published \$\{generatedAt/);
  assert.match(app, /\{sharedMode && <div className="sidebar-bottom">/);
  assert.match(app, /collection-tools-intro[\s\S]*collection-tool-actions[\s\S]*create-shelf-button/);
  assert.match(styles, /\.collection-tools\{[^}]*display:flex[^}]*align-items:center/);
  assert.match(styles, /\.collection-tool-actions\{[^}]*flex-wrap:nowrap/);
  assert.match(styles, /@media\(max-width:1100px\) and \(min-width:761px\)\{\.collection-tools\{[^}]*flex-direction:column/);
});

test('owned status is owner-controlled, optimistic, and displayed as a muted card tag', async () => {
  const app = await read('src/App.jsx');
  const data = await read('src/supabase-data.js');
  const styles = await read('src/media-layout.css');
  const migration = await read('supabase/migrations/20260713090000_owned_media.sql');

  assert.match(data, /star_rating,owned,runtime/);
  assert.match(data, /owned: item\.owned \?\? false/);
  assert.match(app, /setOptimisticOwned\(next\)[\s\S]*onUpdate\(\{ owned: next \}/);
  assert.match(app, /media-owned-tag', !item\.owned && 'is-placeholder'[\s\S]*item\.owned \? 'Owned'/);
  assert.match(styles, /\.media-card-meta \.media-owned-tag[\s\S]*color: #81786c/);
  assert.match(migration, /c\.owner_id = auth\.uid\(\)/);
  assert.match(migration, /before update of owned/);
});

test('book cards show the author while drawer and filters retain format', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /function mediaCardDisplayTags\(item\)[\s\S]*item\.type === 'book'[\s\S]*item\.creator\?\.trim\(\)/);
  assert.match(app, /function MediaCard[\s\S]*mediaCardDisplayTags\(item\)/);
  assert.match(app, /function MediaDrawer[\s\S]*mediaDisplayTags\(item\)/);
  assert.match(app, /const formats = unique\(items\.flatMap\(mediaDisplayTags\)\)/);
});

test('ownership filtering is available everywhere and matches Owned and Unowned explicitly', async () => {
  const app = await read('src/App.jsx');
  assert.deepEqual(OWNERSHIP_FILTER_OPTIONS, [['owned', 'Owned'], ['unowned', 'Unowned']]);
  assert.equal(matchesOwnership(true, []), true);
  assert.equal(matchesOwnership(false, []), true);
  assert.equal(matchesOwnership(true, ['owned']), true);
  assert.equal(matchesOwnership(false, ['owned']), false);
  assert.equal(matchesOwnership(false, ['unowned']), true);
  assert.equal(matchesOwnership(true, ['unowned']), false);
  assert.equal(matchesOwnership(true, ['owned', 'unowned']), true);
  assert.equal(matchesOwnership(false, ['owned', 'unowned']), true);
  assert.equal(matchesMediaFacets({ owned: false }, { ownership: ['owned'] }, () => []), false);
  assert.equal(matchesMediaFacets({ owned: true }, { ownership: ['owned'] }, () => []), true);
  assert.match(app, /MultiSelect label="Ownership"[\s\S]*OWNERSHIP_FILTER_OPTIONS/);
  assert.doesNotMatch(app, /data\.mainWatchlist && <MultiSelect label="Ownership"/);
});

test('exported backups can be validated and imported through the owner-only merge workflow', async () => {
  const backup = {
    format: 'media-room/v1',
    collection: { id: 'collection-a', title: 'A Collection', descriptions: { screen: 'Hello' } },
    shelves: [{ shelf_id: 'shelf-a', section: 'screen', name: 'Watchlist' }],
    media: [{ item_id: 'media-a', type: 'film', title: 'Arrival', lists: ['shelf-a'] }],
  };
  assert.deepEqual(validateCollectionBackup(backup), { backup, shelfCount: 1, mediaCount: 1 });
  assert.deepEqual(parseCollectionBackup(JSON.stringify(backup)), { backup, shelfCount: 1, mediaCount: 1 });
  assert.throws(() => parseCollectionBackup('{'), /valid JSON/);
  assert.throws(() => validateCollectionBackup({ ...backup, format: 'unknown' }), /unsupported format/);

  const app = await read('src/App.jsx');
  const writes = await read('src/media-write.js');
  const migration = await read('supabase/migrations/20260713100000_import_collection_backups.sql');
  assert.match(app, /type="file"[\s\S]*Import backup/);
  assert.match(app, /Matching records will be updated[\s\S]*remain untouched/);
  assert.match(writes, /rpc\/import_collection_backup/);
  assert.match(migration, /format' is distinct from 'media-room\/v1'/);
  assert.match(migration, /c\.owner_id = auth\.uid\(\)/);
  assert.match(migration, /on conflict \(collection_id, legacy_id\) do update/);
  assert.doesNotMatch(migration, /delete from public\.(media_items|shelves)/);
});

test('poster enrichment is labelled Find posters', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /Finding posters…'[\s\S]{0,140}: 'Find posters'/);
  assert.doesNotMatch(app, />Enrich posters</);
});

test('backup import execution is hardened and database errors reach the UI', async () => {
  const app = await read('src/App.jsx');
  const migration = await read('supabase/migrations/20260713110000_fix_backup_import_execution.sql');
  assert.match(migration, /insert into public\.shelves as current_shelf/);
  assert.match(migration, /current_shelf\.is_required or excluded\.is_required/);
  assert.match(migration, /insert into public\.media_items as current_media/);
  assert.match(migration, /exception when others[\s\S]*'error', sqlerrm/);
  assert.match(migration, /notify pgrst, 'reload schema'/);
  assert.match(app, /result\?\.ok === false/);
  assert.match(app, /Backup import failed: \$\{error\.message\}/);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ message: 'Database rejected the import.', details: 'Specific reason.' }), { status: 400 });
  try {
    await assert.rejects(() => supabaseRequest('/rest/v1/rpc/test'), /Database rejected the import\. Specific reason\./);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Supabase RPC bodies are sent as JSON so PostgREST resolves named function arguments', async () => {
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, options) => {
    captured = { url, options };
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  try {
    await supabaseRequest('/rest/v1/rpc/load_collection_library', {
      method: 'POST',
      body: { target_collection_id: 'collection-a', target_library_id: 'library-a' },
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(captured.options.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(captured.options.body), {
    target_collection_id: 'collection-a',
    target_library_id: 'library-a',
  });
});

test('backup import repairs older schemas missing provider metadata', async () => {
  const migration = await read('supabase/migrations/20260713120000_ensure_backup_external_ids.sql');
  assert.match(migration, /add column if not exists external_ids jsonb not null default '\{\}'::jsonb/);
  assert.match(migration, /notify pgrst, 'reload schema'/);
});

test('owners can open a collection Bin and restore media or shelves', async () => {
  const app = await read('src/App.jsx');
  const writes = await read('src/media-write.js');
  const styles = await read('src/public.css');
  assert.match(app, /Bin\{binCount \? ` \(\$\{binCount\}\)` : ''\}/);
  assert.match(app, /function CollectionBinDrawer/);
  assert.match(app, /onRestoreMedia[\s\S]*setMediaDeleted\(accessToken, item\.database_id, false\)/);
  assert.match(app, /onRestoreShelf[\s\S]*updateShelf\(accessToken, shelf\.shelf_id, \{ deleted_at: null \}\)/);
  assert.match(app, /onRestoreShelf[\s\S]*Supabase did not restore the shelf/);
  assert.match(app, /CollectionBinDrawer[\s\S]*Delete forever/);
  assert.match(app, /onDeleteMedia[\s\S]*permanentlyDeleteMedia/);
  assert.match(app, /onDeleteShelf[\s\S]*deleteShelf/);
  assert.match(app, /onDeleteMedia[\s\S]*optimistic: true[\s\S]*media: data\.media\.filter[\s\S]*onDataChange\(optimisticData\)/);
  assert.match(app, /onDeleteShelf[\s\S]*optimistic: true[\s\S]*mediaShelves: data\.mediaShelves\.filter[\s\S]*onDataChange\(optimisticData\)/);
  assert.match(app, /sourceShelves[\s\S]*filter\(\(shelf\) => !shelf\.deleted_at\)/);
  assert.match(app, /Supabase did not move the shelf to the Bin/);
  assert.match(app, /if \(!deleted\?\.length\) throw new Error\('Supabase did not delete the media item\.'/);
  assert.match(app, /catch \(error\) \{ onDataChange\(previousData\); notify\(`\$\{item\.title\} could not be deleted/);
  assert.match(writes, /permanentlyDeleteMedia[\s\S]*Prefer: 'return=representation'/);
  assert.match(writes, /deleteShelf[\s\S]*Prefer: 'return=representation'/);
  assert.match(app, /It has been restored to the Bin/);
  assert.doesNotMatch(app, /drawer-danger-zone[\s\S]{0,400}Delete permanently/);
  assert.match(styles, /\.collection-bin-drawer/);
  assert.match(styles, /\.bin-row-actions/);
});

test('custom libraries can be permanently deleted from the Bin without weakening default-library protections', async () => {
  const app = await read('src/App.jsx');
  const data = await read('src/supabase-data.js');
  const writes = await read('src/media-write.js');
  const migration = await read('supabase/migrations/20260728010000_permanent_library_deletion.sql');
  assert.match(app, /onDeleteLibrary=\{async \(library\)/);
  assert.match(app, /loadLibraryDeletionImpact\(\{ libraryId: library\.id, accessToken \}\)/);
  assert.match(app, /title: `Permanently delete \$\{library\.name\}\?`/);
  assert.match(app, /contains \$\{shelfCount\}[\s\S]*and \$\{itemCount\}/);
  assert.match(app, /mediaShelves: \(data\.mediaShelves \|\| \[\]\)\.filter\(\(row\) => row\.library_id !== library\.id\)/);
  assert.match(app, /onInvalidateLibrary\?\.\(library\.id\)/);
  assert.match(data, /loadLibraryDeletionImpact[\s\S]*library_id: 'eq\.' \+ libraryId[\s\S]*shelfCount: shelves\.length, itemCount: mediaItems\.length/);
  assert.match(writes, /permanentlyDeleteLibrary[\s\S]*rpc\/permanently_delete_library/);
  assert.match(migration, /if target\.is_protected then[\s\S]*Default libraries cannot be permanently deleted/);
  assert.match(migration, /if target\.deleted_at is null then[\s\S]*Only libraries in the Bin can be permanently deleted/);
  assert.match(migration, /delete from public\.media_items as item where item\.library_id = target\.id;[\s\S]*delete from public\.shelves as shelf where shelf\.library_id = target\.id;[\s\S]*delete from public\.libraries as library where library\.id = target\.id;/);
});

test('missing permanent-library RPC is restored and deletion errors remain actionable', async () => {
  const app = await read('src/App.jsx');
  const migration = await read('supabase/migrations/20260814010000_restore_permanent_library_deletion.sql');
  assert.match(migration, /create or replace function public\.permanently_delete_library\(target_library_id uuid\)/);
  assert.match(migration, /if target\.is_protected then[\s\S]*Default libraries cannot be permanently deleted/);
  assert.match(migration, /if target\.deleted_at is null then[\s\S]*Only libraries in the Bin can be permanently deleted/);
  assert.match(migration, /delete from public\.media_items as item where item\.library_id = target\.id;[\s\S]*delete from public\.shelves as shelf where shelf\.library_id = target\.id;[\s\S]*delete from public\.libraries as library where library\.id = target\.id;/);
  assert.match(migration, /grant execute on function public\.permanently_delete_library\(uuid\) to authenticated/);
  assert.match(migration, /notify pgrst, 'reload schema'/);
  assert.match(app, /\$\{library\.name\} could not be deleted: \$\{error\.message\} It remains in the Bin\./);
});

test('drawer Edit action is inline with reactions and uses the walnut brand treatment', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  assert.match(app, /<ReactionControls[^\n]+labelled>\s+\{canEdit && <Button className="drawer-edit-button primary"[^\n]+>Edit<\/Button>\}/);
  assert.match(styles, /\.drawer-status-actions \.drawer-edit-button\{[^}]+background:var\(--brand-brown\);border-color:var\(--brand-brown\)/);
  assert.match(styles, /\.drawer-status-actions \.drawer-edit-button:hover\{background:color-mix\(in srgb,var\(--brand-brown\) 84%,#000\)/);
});

test('watch provider lookups prefer saved TMDB IDs and wait for item details before using title and year', () => {
  const film = { type: 'film', year: 1999, external_ids: { tmdb: 'movie:550' } };
  const series = { type: 'television', year: 2013, external_ids: { tmdb_id: '46533' } };
  assert.deepEqual(watchProviderLookup(film, 'Custom title', true), { type: 'movie', id: 550 });
  assert.deepEqual(watchProviderLookup(series, 'The Americans', false), { type: 'tv', id: 46533 });
  const olderItem = { type: 'television', year: '2013' };
  assert.equal(watchProviderLookup(olderItem, 'The Americans', true), null);
  assert.deepEqual(watchProviderLookup(olderItem, ' The Americans ', false), { type: 'tv', title: 'The Americans', year: 2013 });
  assert.equal(watchProviderLookup({ type: 'film' }, 'Unknown film', false), null);
});

test('shelf creation remains cache-authoritative after reload failures and stale library responses', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /sectionRequests\.current\.run\([\s\S]*onResolve: \(loaded\) => mergeLoadedSection\(targetCollectionId, loaded\)/);
  assert.match(app, /const created = await createShelf[\s\S]*const row = created\?\.\[0\]/);
  assert.match(app, /loadedLibraries: \[\.\.\.new Set\([\s\S]*currentLibrary\.id/);
  assert.match(app, /mediaShelves: \[\.\.\.\(data\.mediaShelves \|\| \[\]\)\.filter[\s\S]*createdShelf\]/);
  assert.match(app, /Shelf created and kept visible\. The latest library data could not be reloaded yet\./);
  assert.match(app, /creatingShelfRequestRef\.current/);
  assert.match(app, /disabled=\{!name\.trim\(\) \|\| saving \|\| !canCreate\}/);
});

test('add and edit share contextual media details while only shelf placement is additionally required', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  assert.match(app, /function MediaDetailFields/);
  assert.doesNotMatch(app, /Add as much or as little detail as you like, then choose at least one shelf/);
  assert.match(app, /<details ref=\{optionalFieldsRef\} className="optional-media-section" open=\{importMode \|\| initialDraft\?\.detailsOpen\}>[\s\S]*Everything can be left blank\.[\s\S]*<\/details>\s*<div className="add-status-options">/);
  for (const label of ['Director', 'Format', 'Platforms', 'Genres', 'Runtime', 'Poster URL', 'Description', 'Notes']) assert.match(app, new RegExp(`>${label}`));
  assert.match(app, /section === 'book' && <label>\{terminology\?\.creator \|\| 'Author'\}<input value=\{form\.creator\}/);
  assert.match(app, /section === 'game' && <label>\{terminology\?\.creator \|\| 'Developer'\} and\/or Publisher<input value=\{form\.creator\}/);
  assert.match(app, /section === 'other' && <label>\{terminology\?\.creator \|\| 'Creator'\}<input value=\{form\.creator\}/);
  assert.match(app, /Mark as Owned/);
  assert.match(app, /section === 'screen'[\s\S]*Mark Priority Watch/);
  assert.match(app, /if \(priorityWatch && account\?\.profile\?\.id\) \{\s+try \{ await setMediaReaction\(accessToken, created\.id, 'priority', true, canonicalIdentityPreview\)/);
  assert.match(app, /fixedShelf \? 'Collaborative shelf' : 'Choose at least one shelf'/);
  assert.match(app, /section === 'game'[\s\S]*Platforms \(comma separated\)[\s\S]*: <label>Format/);
  assert.match(app, /section === 'screen' && <label>Runtime \(minutes\)/);
  assert.doesNotMatch(app, /!compact && <label>Runtime/);
  assert.match(app, /Name of film or show[\s\S]*Name of book[\s\S]*Name of video game/);
  assert.doesNotMatch(app, /Add the muted Owned tag|Add your priority stamp/);
  assert.match(styles, /\.optional-media-section/);
  assert.match(styles, /\.add-status-options/);
  assert.match(styles, /\.editor-layer \{ z-index: 140; \}/);
  assert.match(styles, /\.add-media-layer\{[^}]*align-items:flex-start[^}]*overflow-y:auto/);
});

test('shelf controls use consistent spacing and headline-style labels', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  assert.match(app, />Arrange Shelf</);
  assert.match(app, />Add Item</);
  assert.match(styles, /\.shelf-content-actions\{[^}]*gap:7px/);
});

test('the shelf arranger is a viewport modal and shelf moves preserve the viewport instantly', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /function ArrangeShelfDialog[\s\S]*return createPortal\([\s\S]*document\.body\)/);
  assert.match(app, /arrange-dialog fixed-set-arranger" role="dialog" aria-modal="true"/);
  assert.match(app, /const moveShelfWithViewport = \(direction\) =>[\s\S]*previousTop[\s\S]*onMoveShelf\(direction\)[\s\S]*window\.scrollBy\(\{ top: nextTop - previousTop, behavior: 'auto' \}\)/);
  assert.match(app, /Move shelf down[\s\S]*moveShelfWithViewport\(1\)/);
});

test('shelf arranging has undo redo, generous drag targets, and button-only debounced shelf ordering', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  assert.match(app, /className="arrange-history"[\s\S]*<Undo2[\s\S]*Undo[\s\S]*<Redo2[\s\S]*Redo/);
  assert.doesNotMatch(app, /Move items only where you choose|Drag to reorder shelf|shelfDragging=|onShelfDragStart=/);
  assert.match(app, /window\.setTimeout\(\(\) => \{ void persistShelfOrder\(\); \}, 650\)/);
  assert.match(app, /Shelf order could not be saved\. The previous order was restored\./);
  assert.match(styles, /\.arrange-entry:is\(\.drop-before,\.drop-after\)::after\{[^}]*height:3px[^}]*pointer-events:none/);
  assert.match(app, /event\.dataTransfer\.dropEffect = .move.[\s\S]*move\(drag\.identity, position\)/);
});

test('shelf arranging saves every active item independently of filters and treats refresh as best effort', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /const arrangedMedia = items\.filter\(\(item\) => !item\.optimistic\);[\s\S]*?indexShelfItems\(arrangedMedia, data\.media, shelves\)/);
  assert.match(app, /const arrangeItems = arrangeItemsByShelf\.get\(shelf\.shelf_id\) \|\| \[\]/);
  assert.match(app, /<MediaShelf[^>]*items=\{shelfItems\} arrangeItems=\{arrangeItems\}/);
  assert.match(app, /function MediaShelf\(\{ shelf, items, arrangeItems = items,/);
  assert.match(app, /<ArrangeShelfDialog shelf=\{shelf\} items=\{arrangeItems\}/);
  assert.match(app, /await reorderShelfMedia\([^)]+\); if \(shelf\.datedItems\) await onInvalidateLibrary\?\.\(shelf\.library_id, data\.collectionId\); notify\('Item order saved\.'\); void refresh\(\{ fresh: true \}\)\.catch/);
  assert.match(app, /Item order could not be saved: \$\{error\.message\}/);
  assert.match(app, /The shelf order could not be saved: \$\{error\.message\}/);
});

test('historical cross-type shelf links are excluded from library views and ordering', async () => {
  const [app, data, migration] = await Promise.all([
    read('src/App.jsx'),
    read('src/supabase-data.js'),
    read('supabase/migrations/20260818010000_ignore_incompatible_shelf_links.sql'),
  ]);
  assert.match(app, /mediaSection\(item\) === \(currentLibrary\?\.type \|\| section\)\s*&& \(!currentLibrary \|\| item\.library_id === currentLibrary\.id \|\| item\.lists/);
  assert.match(data, /id: 'in\.\(' \+ linkedIds\.join\(','\) \+ '\)', collection_id: 'eq\.' \+ collection\.id, type: mediaTypeFilter/);
  assert.match(migration, /home\.id=m\.library_id and home\.type=l\.type/);
  assert.match(migration, /with compatible as materialized[\s\S]*?home\.type=target_library_type[\s\S]*?from compatible c/);
  assert.doesNotMatch(migration, /delete from public\.(shelf_media_items|media_items)/i);
});

test('every shelf has a compact random picker scoped to its visible items', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  assert.match(app, /function pickRandomItem\(items\)[\s\S]*Math\.floor\(Math\.random\(\) \* items\.length\)/);
  assert.match(app, /<MediaShelf[^>]*items=\{shelfItems\}[\s\S]*onRandomOpen=\{\(\) => openRandomPick\(shelfItems, shelf\.shelf_id\)\}/);
  assert.match(app, /className="button random-pick shelf-pick-action"[\s\S]*disabled=\{!items\.length\}[\s\S]*onClick=\{onRandomOpen\}><span>Pick<\/span><Shuffle size=\{15\} \/><\/button>/);
  assert.match(styles, /\.shelf-pick-action\{align-self:center;flex:0 0 auto\}/);
  assert.match(styles, /@media\(min-width:581px\)\{\.shelf-pick-action\{flex-direction:row-reverse;font-size:11px\}\}/);
  assert.match(styles, /@media\(max-width:580px\)\{\.shelf-pick-action\{order:99;margin-left:auto\}/);
  assert.match(styles, /@media\(max-width:420px\)[\s\S]*\.shelf-pick-action span\{display:none\}/);
});

test('shelf reordering completes the visible order with active server-only memberships', async () => {
  const completed = completeShelfOrder(
    ['visible-b', 'visible-a'],
    [
      { media_item_id: 'visible-a' },
      { media_item_id: 'hidden-active' },
      { media_item_id: 'hidden-deleted' },
      { media_item_id: 'visible-b' },
    ],
    [{ id: 'visible-a' }, { id: 'visible-b' }, { id: 'hidden-active' }],
  );
  assert.deepEqual(completed, ['visible-b', 'visible-a', 'hidden-active']);
  const writes = await read('src/media-write.js');
  assert.match(writes, /loadCompleteActiveShelfOrder[\s\S]*shelf_media_items[\s\S]*deleted_at: 'is\.null'[\s\S]*ordered_media_ids: completeOrder/);
});

test('shelf reordering preserves server-only memberships instead of rejecting a valid visible order', async () => {
  const migration = await read('supabase/migrations/20260720050000_resilient_shelf_reordering.sql');
  assert.doesNotMatch(migration, /Order must include every active shelf item|active_count <>/);
  assert.match(migration, /if exists \([\s\S]*Media item is not active on this shelf/);
  assert.match(migration, /preserved as \([\s\S]*not \(smi\.media_item_id = any/);
  assert.match(migration, /requested_count \+ row_number\(\)/);
  assert.match(migration, /public\.can_manage_collection\(collection_id\)/);
});

test('mobile shelf controls and arranger keep a clear compact reading order', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  assert.match(app, /className="arrange-lane-headings"><h3>ROW 1 SETS<\/h3><h3>ROW 2 SETS<\/h3><\/div>/);
  assert.match(app, /Math\.ceil\(sets\.length \/ 2\)[\s\S]*className="arrange-set-pair"[\s\S]*sets\.slice\(pairIndex \* 2, pairIndex \* 2 \+ 2\)/);
  assert.doesNotMatch(app, /setIndex % 2 === lane/);
  assert.match(styles, /\.arrange-lanes\{display:flex;flex-direction:column;gap:14px/);
  assert.match(styles, /\.arrange-lane-headings,\.arrange-set-pair\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\);align-items:start/);
  assert.match(styles, /@media\(max-width:760px\)\{\.arrange-lane-headings\{display:none\}\.arrange-set-pair\{grid-template-columns:1fr\}/);
  assert.match(styles, /\.shelf-add-button\{[^}]*box-sizing:border-box!important;[^}]*width:40px!important;[^}]*height:40px!important;[^}]*padding:0!important;[^}]*display:grid!important;place-items:center!important/);
});

test('the collection navigation auto-collapses at medium viewport widths without locking the toggle', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /const AUTO_COLLAPSE_NAV_QUERY = '\(max-width: 1280px\)'/);
  assert.match(app, /useState\(\(\) => window\.matchMedia\?\.\(AUTO_COLLAPSE_NAV_QUERY\)\.matches \?\? false\)/);
  assert.match(app, /const collapseAtMediumWidth = \(event\) => \{ if \(event\.matches\) setNavCollapsed\(true\); \}/);
  assert.match(app, /viewport\.addEventListener\?\.\('change', collapseAtMediumWidth\)/);
  assert.match(app, /onClick=\{\(\) => setNavCollapsed\(\(current\) => !current\)\}/);
});

test('queue shelf metadata remains compatible while shelf dialogs omit its designation control', async () => {
  const app = await read('src/App.jsx');
  const data = await read('src/supabase-data.js');
  const migration = await read('supabase/migrations/20260715030000_queue_shelves.sql');
  assert.doesNotMatch(app, /Backlog \/ To Play shelf/);
  assert.doesNotMatch(app, /Watchlist \/ To Watch shelf/);
  assert.doesNotMatch(app, /is_queue_list: queueList/);
  assert.match(app, /show_in_main_watchlist: mainWatchlist/);
  assert.match(data, /queueList: Boolean\(shelf\.is_queue_list\)/);
  assert.match(migration, /add column if not exists is_queue_list boolean not null default false/);
  assert.match(migration, /\('screen','Watchlist',1000,true,false,true\)/);
  assert.match(migration, /\('book','Reading List',1000,false,true,true\)/);
});

test('Add Item and Move to Bin use immediate optimistic state with rollback', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /temporaryId = `optimistic-/);
  assert.match(app, /active\(visibleMediaWithAdditions\(data\.media, \[\.\.\.optimisticMediaItems, \.\.\.pendingAdditions\]\)\)/);
  assert.match(app, /optimistic: true, onConfirm: async \(\) => \{ const previousData = data/);
  assert.match(app, /setSelectedMediaId\(null\);\s+try \{\s+await setMediaDeleted/);
  assert.match(app, /if \(optimistic\) \{ onClose\(\); Promise\.resolve\(onConfirm\(\)\)/);
});

test('detail enrichment is section-scoped, reviewable, and blank-only', async () => {
  const app = await read('src/App.jsx');
  const writes = await read('src/media-write.js');
  const edge = await read('supabase/functions/enrich-details/index.ts');
  assert.match(app, /enrichDetailsInCurrentSection/);
  assert.match(app, /function DetailEnrichmentDialog/);
  assert.match(app, /Save New Details/);
  assert.doesNotMatch(app, /poster-review-panel/);
  assert.match(writes, /requestEnrichment\(accessToken, 'details'/);
  assert.match(edge, /slice\(0, 50\)/);
  assert.match(edge, /isBlank\(item\[field\]\) && !isBlank\(next\)/);
  assert.match(edge, /RAWG_API_KEY/);
});

test('poster selection is optimistic and closes its chooser immediately', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /const optimisticData = \{[\s\S]*poster_url: posterUrl[\s\S]*setData\(optimisticData\)/);
  assert.match(app, /setPosterReviewOpen\(false\); setPosterReviewBusy\(false\); setPosterReviewError\(''\); onChoosePoster/);
  assert.match(app, /Previous artwork restored/);
});

test('branding and consolidated collection controls remain polished', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  assert.doesNotMatch(app, /Screen, shelf & story|SCREEN, SHELF & STORY|EVERYONE’S NEXT WATCH/i);
  assert.match(styles, /\.sidebar \.brand\{[^}]*border-bottom:0/);
  assert.match(styles, /\.public-media-command\.dotted\{[^}]*background:#fbf3e9/);
  assert.match(styles, /@media\(max-width:760px\)\{\.media-command-heading h1\{font-size:23px/);
});

test('active searches render one temporary deduplicated result grid above real shelves', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  assert.match(app, /const searchResults = queryLower[\s\S]*new Map\(randomPool\.map/);
  assert.match(app, /queryLower && <SearchResultsSection[\s\S]*<div className=\{cls\('dynamic-shelves'/);
  assert.match(app, /function SearchResultsSection/);
  assert.doesNotMatch(app, /Each matching title appears once\. Your shelves remain below\./);
  assert.doesNotMatch(app, /createShelf[\s\S]{0,120}Search Results/);
  assert.match(styles, /\.search-results-grid\{display:grid;grid-template-columns:repeat\(auto-fill,var\(--media-card-width\)\)/);
});

test('private clubs restrict collection visibility and stay admin-only', async () => {
  const app = await read('src/App.jsx');
  const admin = await read('src/admin.js');
  const data = await read('src/data.js');
  const supabaseData = await read('src/supabase-data.js');
  const client = await read('src/supabase.js');
  const migration = await read('supabase/migrations/20260718010000_private_clubs.sql');
  const styles = await read('src/public.css');

  assert.match(migration, /create table if not exists public\.clubs/);
  assert.match(migration, /create table if not exists public\.club_memberships/);
  assert.match(migration, /alter table public\.club_memberships enable row level security/);
  assert.match(migration, /revoke all on public\.clubs from anon, authenticated/);
  assert.match(migration, /revoke all on public\.club_memberships from anon, authenticated/);
  assert.match(migration, /create or replace function public\.shares_club_with/);
  assert.match(migration, /c\.slug = 'kits-collection'/);
  assert.match(migration, /create or replace function public\.can_view_collection/);
  assert.match(migration, /create or replace function public\.can_view_interest/);
  assert.match(migration, /using \(public\.can_view_interest\(media_item_id, user_id\)\)/);
  for (const policy of [
    'Club members can read collections',
    'Club members can read shelves',
    'Club members can read media',
    'Club members can read shelf membership',
    'Club members can read interest markers',
  ]) assert.match(migration, new RegExp(`create policy \\\"${policy}\\\"`));
  assert.match(migration, /create or replace function public\.admin_set_user_clubs/);
  assert.match(migration, /if not public\.is_admin\(\) then raise exception 'Admin access required'/);

  assert.match(client, /Authorization: 'Bearer ' \+ \(accessToken \|\| SUPABASE_PUBLISHABLE_KEY\)/);
  assert.match(data, /loadMediaSnapshot\(\{ fresh = false, collectionId, libraryId = null, section = 'screen', accessToken, mainWatchlistOwnerIds, mainWatchlistClubId, preferLibraryRpc = false, (?:cataloguePreview = false, )?(?:identityEnabled = false, )?(?:identityPreview = false, )?signal \}/);
  assert.match(supabaseData, /loadMainWatchlistFromSupabase\(\{ fresh = false, accessToken, ownerIds, clubId, (?:cataloguePreview = false, )?(?:identityEnabled = false, )?(?:identityPreview = false, )?signal \}/);
  assert.match(supabaseData, /\.filter\(\(interest\) => scopedProfileIds\.has\(interest\.user_id\)\)/);
  assert.match(supabaseData, /collection_id: 'in\.\(' \+ collectionIds\.join\(','\) \+ '\)'/);
  assert.match(admin, /rpc\/admin_list_clubs/);
  assert.match(admin, /rpc\/admin_set_user_clubs/);
  assert.match(app, /const ADMIN_MAIN_CLUB_KEY = 'kits-media-admin-main-club'/);
  assert.match(app, /window\.localStorage\.setItem\(ADMIN_MAIN_CLUB_KEY, clubId\)/);
  assert.match(app, /const displayedCollections = account\?\.profile\?\.role === 'admin' && !viewAsAdmin/);
  assert.match(app, /function ClubMembershipDialog/);
  assert.match(app, /function ClubEditorDialog/);
  assert.match(styles, /\.admin-club-panel/);
});

test('collection share links preserve Club isolation and expose one sanitized anonymous snapshot', async () => {
  const migration = await read('supabase/migrations/20260719020000_revocable_collection_share_links.sql');

  assert.match(migration, /create table public\.collection_share_links/);
  assert.match(migration, /collection_id uuid primary key/);
  assert.match(migration, /encode\(gen_random_bytes\(32\), 'hex'\)/);
  assert.match(migration, /alter table public\.collection_share_links enable row level security/);
  assert.match(migration, /revoke all on public\.collection_share_links from public, anon, authenticated/);
  assert.match(migration, /create or replace function public\.get_shared_collection\(share_token text\)/);
  assert.match(migration, /link\.token = share_token[\s\S]*link\.enabled/);
  assert.match(migration, /p\.approved_at is not null[\s\S]*p\.rejected_at is null[\s\S]*p\.deactivated_at is null/);
  assert.match(migration, /s\.collection_id = c\.id and s\.deleted_at is null/);
  assert.match(migration, /m\.collection_id = c\.id and m\.deleted_at is null/);
  assert.match(migration, /join public\.shelves s[\s\S]*join public\.media_items m/);
  assert.match(migration, /grant execute on function public\.get_shared_collection\(text\) to anon, authenticated/);
  assert.doesNotMatch(migration, /create (?:or replace )?policy/i);
  assert.doesNotMatch(migration, /create or replace function public\.can_view_collection/);
  assert.doesNotMatch(migration, /media_interest|public_profiles/);
});

test('share management supports stable disablement, rotation, deletion, and optimistic rollback', async () => {
  const migration = await read('supabase/migrations/20260719020000_revocable_collection_share_links.sql');
  const app = await read('src/App.jsx');
  const share = await read('src/collection-share.js');

  assert.match(migration, /create_collection_share\(target_collection_id uuid, rotate_token boolean default false\)/);
  assert.match(migration, /case when rotate_token then encode\(gen_random_bytes\(32\), 'hex'\) else collection_share_links\.token end/);
  assert.match(migration, /set_collection_share_enabled\(target_collection_id uuid, share_enabled boolean\)/);
  assert.match(migration, /delete_collection_share\(target_collection_id uuid\)/);
  assert.match(migration, /c\.owner_id = auth\.uid\(\)/);
  assert.match(share, /fresh: true/);
  assert.match(share, /'Cache-Control': 'no-store'/);
  assert.match(app, /const optimistic = \{ \.\.\.share, enabled: !share\.enabled \}/);
  assert.match(app, /setShare\(previous\)[\s\S]*Previous setting restored/);
  assert.match(app, /setShare\(null\)[\s\S]*setShare\(previous\)/);
});

test('shared collection routing is read-only and completely isolated from Main Watchlist state', async () => {
  const app = await read('src/App.jsx');
  const data = await read('src/data.js');
  const share = await read('src/collection-share.js');

  assert.match(app, /const sharedMode = Boolean\(shareToken \|\| publicUsername\)/);
  assert.match(app, /sharedMode[\s\S]*await loadPublicCollection\(publicUsername\)[\s\S]*await loadSharedCollection\(shareToken\)[\s\S]*await loadMediaSnapshot/);
  assert.match(app, /if \(!sharedMode\) \{[\s\S]*cacheSnapshot/);
  assert.match(app, /!sharedMode[\s\S]*account\?\.profile\?\.approved_at/);
  assert.match(app, /const isAdmin = isAdminAccount && viewAsAdmin && !sharedMode/);
  assert.match(app, /const canReact = Boolean\(!sharedMode/);
  assert.match(app, /data\.shared && <span className="eyebrow">SHARED COLLECTION/);
  assert.match(app, /\{sharedMode && <div className="sidebar-bottom">[\s\S]*<small>Read-only link<\/small>/);
  assert.match(share, /share link is unavailable or has been revoked/i);
  assert.doesNotMatch(data, /loadSharedCollection|get_shared_collection/);
  assert.match(share, /mapSnapshot\(payload\.collection, payload\.shelves \|\| \[\], payload\.media \|\| \[\], payload\.memberships \|\| \[\],[\s\S]*libraries, selected\)/);
  assert.match(share, /shared: true/);
});

test('share URLs use a validated 256-bit token query route', async () => {
  const { buildCollectionShareUrl, readShareToken, SHARE_TOKEN_PATTERN } = await import('../src/collection-share.js');
  const token = 'ab'.repeat(32);
  assert.equal(SHARE_TOKEN_PATTERN.test(token), true);
  assert.equal(readShareToken({ search: `?share=${token.toUpperCase()}` }), token);
  assert.equal(readShareToken({ search: '?share=short' }), 'short');
  assert.equal(readShareToken({ search: '' }), '');
  assert.equal(buildCollectionShareUrl(token, { href: 'https://example.test/media-room/?old=1#section' }), `https://example.test/media-room/?share=${token}`);
});

test('Open accounts have stable username links that fail closed without affecting secure links', async () => {
  const app = await read('src/App.jsx');
  const share = await read('src/collection-share.js');
  const migration = await read('supabase/migrations/20260719050000_open_public_collections.sql');
  const fallback = await read('public/404.html');
  assert.match(app, />Secure link<\/strong>/);
  assert.match(app, />Short link<\/strong>/);
  assert.match(app, /const optimistic = \{ \.\.\.publicStatus, enabled: !publicStatus\.enabled \}/);
  assert.match(app, /setPublicStatus\(previous\)[\s\S]*Previous setting restored/);
  assert.match(app, /Switch to Closed/);
  assert.match(app, /Secure links are unchanged/);
  assert.match(app, /This collection address is invalid, unavailable, Closed, disabled, deleted, or has been replaced/);
  assert.doesNotMatch(app, /sharedMode \?[^\n]*: \{error\}/);
  assert.match(share, /new URL\(`u\/\$\{encodeURIComponent\(username\)\}`, appSiteUrl\(\)\)/);
  assert.match(share, /get_public_collection_by_username/);
  assert.match(share, /Cache-Control': 'no-store'/);
  assert.match(migration, /public_collection_enabled boolean not null default false/);
  assert.match(migration, /p\.public_collection_enabled/);
  assert.match(migration, /p\.approved_at is not null[\s\S]*p\.rejected_at is null[\s\S]*p\.deactivated_at is null/);
  assert.match(migration, /s\.deleted_at is null/);
  assert.match(migration, /m\.deleted_at is null/);
  assert.doesNotMatch(migration, /club_memberships|media_interests|friendships/);
  assert.match(fallback, /media-room-public-route/);
});

test('deactivated collections stay out of admin navigation and Main Watchlist reads', async () => {
  const migration = await read('supabase/migrations/20260718020000_hide_deactivated_collections.sql');
  const clubs = await read('supabase/migrations/20260718010000_private_clubs.sql');

  assert.match(clubs, /public\.profile_is_active\(c\.owner_id\)/);
  assert.match(migration, /using \(public\.can_view_collection\(id\)\)/);
  assert.doesNotMatch(migration, /can_view_collection\(id\) or public\.can_manage_collection\(id\)/);
  assert.match(migration, /public\.can_view_collection\(collection_id\)[\s\S]*deleted_at is null or public\.can_manage_collection\(collection_id\)/);
  assert.match(migration, /public\.can_view_collection\(s\.collection_id\)[\s\S]*s\.deleted_at is null or public\.can_manage_collection\(s\.collection_id\)/);
  assert.match(migration, /public\.can_view_collection\(m\.collection_id\)[\s\S]*m\.deleted_at is null or public\.can_manage_collection\(m\.collection_id\)/);
});

test('collection titles use a plain apostrophe for current and future members', async () => {
  const migration = await read('supabase/migrations/20260718030000_fix_collection_apostrophes.sql');

  assert.match(migration, /update public\.collections c[\s\S]*p\.display_name \|\| '''s Collection'/);
  assert.match(migration, /c\.slug <> 'kits-collection'/);
  assert.match(migration, /create or replace function public\.update_own_display_name/);
  assert.match(migration, /create or replace function public\.approve_profile/);
  assert.equal((migration.match(/'''s Collection'/g) || []).length, 3);
  assert.doesNotMatch(migration, /â|€™|’s Collection/);
});

test('enrichment requests are cached, server-rate-limited, and return retry timing to the UI', async () => {
  const app = await read('src/App.jsx');
  const writes = await read('src/media-write.js');
  const client = await read('src/supabase.js');
  const poster = await read('supabase/functions/enrich-poster/index.ts');
  const details = await read('supabase/functions/enrich-details/index.ts');
  const migration = await read('supabase/migrations/20261211010000_enrichment_token_buckets.sql');

  assert.match(writes, /ENRICHMENT_CACHE_MS = 30 \* 60 \* 1000/);
  assert.match(writes, /cachedEnrichmentRequest\(`poster:/);
  assert.match(writes, /cachedEnrichmentRequest\(`details:/);
  assert.match(client, /error\.retryAfter = Number\(payload\?\.retry_after/);
  assert.match(app, /Find posters in \$\{formatEnrichmentCooldown\(posterRetryAfter\)\}/);
  assert.match(app, /Enrich details in \$\{formatEnrichmentCooldown\(detailsRetryAfter\)\}/);
  for (const edge of [poster, details]) {
    assert.match(edge, /claim_enrichment_request/);
    assert.match(edge, /'Retry-After'/);
    assert.match(edge, /status, headers/);
  }
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /\('poster-search', 1, 600\)/);
  assert.match(migration, /\('details-search', 1, 600\)/);
  assert.match(migration, /\('poster-batch', 10, 60\)/);
  assert.match(migration, /\('details-batch', 10, 60\)/);
  assert.match(migration, /grant execute on function public\.claim_enrichment_request\(text\) to authenticated/);
  assert.match(migration, /alter table public\.enrichment_token_buckets enable row level security/);
});

test('Add Item Enter shares the Search action and suppresses implicit submission', async () => {
  const component = await read('src/AddItemTitleSearch.jsx');
  assert.match(component, /searchDisabled = saving \|\| !title\.trim\(\) \|\| panel\?\.searching/);
  assert.match(component, /event\.key !== 'Enter' \|\| event\.nativeEvent\.isComposing \|\| event\.keyCode === 229/);
  assert.match(component, /event\.preventDefault\(\);\s+if \(!event\.repeat\) searchTitle\(\);/);
  assert.match(component, /disabled=\{searchDisabled\} onClick=\{searchTitle\}/);
});

test('pending additions sort on dated shelves and reconcile with one authoritative card', async () => {
  const { pendingAddedMedia, visibleMediaWithAdditions, reconcileAddedMedia } = await import('../src/add-item-save.js');
  const { indexShelfItems } = await import('../src/media-index.js');
  const shelves = [{ shelf_id: 'dated', datedItems: true, dateOrder: 'earliest' }, { shelf_id: 'watchlist' }];
  const item = {
    id: 'add-id', library_id: 'screen', collection_id: 'collection', title: 'Matched film', type: 'film',
    logged_on: '2026-06-10', star_rating: 4.5, external_ids: { tmdb: '12' },
  };
  const pending = pendingAddedMedia(item, item.id, ['dated', 'watchlist'], shelves, 'beginning');
  const later = { database_id: 'later', item_id: 'later', logged_on: '2026-06-11', lists: ['dated'], list_positions: { dated: 1000 } };
  const optimistic = visibleMediaWithAdditions([later], [pending]);
  assert.equal(optimistic[1].optimistic, true);
  assert.deepEqual(indexShelfItems(optimistic, [later], shelves).get('dated').map(({ item_id }) => item_id), [item.id, 'later']);
  const result = { ...item, replayed: true, description: 'Provider metadata', memberships: [{ shelf_id: 'dated', position: 800 }, { shelf_id: 'watchlist', position: 900 }] };
  const reconciled = reconcileAddedMedia([later, { ...pending, optimistic: false }], pending, result);
  assert.equal(reconciled.length, 2);
  assert.equal(reconciled[1].optimistic, false);
  assert.equal(reconciled[1].description, 'Provider metadata');
  assert.equal(reconciled[1].details_loaded, true);
  assert.deepEqual(reconciled[1].external_ids, { tmdb: '12' });
  assert.deepEqual(reconciled[1].list_positions, { dated: 800, watchlist: 900 });
  assert.deepEqual(visibleMediaWithAdditions(reconciled, [pending]), reconciled);
});

test('Add Item keeps failed drafts across collection navigation and replays saves by UUID', async () => {
  const [app, sql] = await Promise.all([
    read('src/App.jsx'), read('supabase/migrations/20261218080000_retry_safe_add_item.sql'),
  ]);
  assert.match(app, /const id = retryId \|\| crypto\.randomUUID\(\);/);
  assert.match(app, /mediaAddRequests\.current\.has\(id\)/);
  assert.match(app, /const entry = \{ id, accountId: accountScope, collectionId, libraryId: library\.id, draft, pending, status: 'saving' \}/);
  assert.match(app, /status: 'failed', message/);
  assert.match(app, /selectCollection\(entry\.collectionId, \{ libraryId: entry\.libraryId \}\)/);
  assert.match(app, /const snapshot = isCurrent \? dataRef\.current : snapshotCache\.current\.get\(collectionId\)/);
  assert.match(app, /loadingTitleDetails \|\| shelvesLoading \|\| shelvesError \|\| importInspectionLoading \|\| enrichment/);
  assert.match(app, /closeAddItem\(\);\s+return onAddMedia/);
  assert.match(sql, /coalesce\(draft\.id, gen_random_uuid\(\)\)/);
  assert.match(sql, /coalesce\(item_id, gen_random_uuid\(\)\)/);
  assert.equal((sql.match(/on conflict \(id\) do nothing/g) || []).length, 2);
  assert.match(sql, /contributor_id = auth\.uid\(\) and contributed_to_shelf_id = target_shelf_id/);
  assert.match(sql, /else\s+perform public\.change_media_shelf_memberships/);
  assert.match(sql, /else\s+insert into public\.shelf_media_items/);
});

test('Add Item sends the same draft, selected shelves, and activity preview to the atomic RPC on retry', async (t) => {
  const { addMediaOnShelves } = await import('../src/media-write.js');
  const { pendingAddedMedia, reconcileAddedMedia } = await import('../src/add-item-save.js');
  const item = { id: 'item-uuid', type: 'book', title: 'A book', logged_on: '2026-12-31' };
  const shelves = ['logging-shelf', 'ordinary-shelf'];
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push([new URL(url).pathname, JSON.parse(options.body)]);
    if (requests.length === 1) return Response.json({ message: 'Connection lost' }, { status: 503 });
    return Response.json({ ...item, replayed: true, activity_logged: true, memberships: [
      { shelf_id: shelves[0], position: 2 }, { shelf_id: shelves[1], position: 4 },
    ] });
  });

  const pending = pendingAddedMedia(item, item.id, shelves, [], 'end');
  await assert.rejects(addMediaOnShelves('token', item, shelves, false, true), { status: 503 });
  const created = await addMediaOnShelves('token', item, shelves, false, true);
  const expected = ['/rest/v1/rpc/add_media_on_shelves', {
    item_payload: item, shelf_ids: shelves, placement_preview: false, activity_preview: true,
  }];
  assert.deepEqual(requests, [expected, expected]);
  const confirmed = reconcileAddedMedia([pending], pending, created);
  assert.equal(confirmed.length, 1);
  assert.deepEqual(confirmed[0].lists, shelves);
  assert.equal(confirmed[0].logged_on, item.logged_on);
  assert.equal(confirmed[0].optimistic, false);
  assert.equal(Object.hasOwn(confirmed[0], 'activity_logged'), false);
});

test('Add Item consumption uses the existing recording boundary, append function, and membership transaction', async () => {
  const [app, sql] = await Promise.all([
    read('src/App.jsx'), read('supabase/migrations/20261218090000_add_item_logging_shelves.sql'),
  ]);
  assert.match(app, /: await addMediaOnShelves\(accessToken, itemPayload, shelfIds, placementPreview, activityPreview\)/);
  assert.match(sql, /stamp >= public\.media_activity_starts_at\(\)/);
  assert.match(sql, /public\.owns_active_collection\(draft\.collection_id\)/);
  assert.match(sql, /public\.preferred_media_activity_destination\(draft\)/);
  assert.match(sql, /created := public\.create_media_on_shelves[\s\S]*created->>'replayed'[\s\S]*perform public\.append_media_activity/);
  assert.match(sql, /item\.logged_on, activity_request_id/);
  assert.doesNotMatch(sql, /create (?:or replace )?function public\.(?:media_activity_starts_at|log_media_item)\b/);
  assert.doesNotMatch(sql, /(?:update|delete from|truncate) public\.media_activity_events\b/);
});

test('Add Item suppression uses private transaction state and needs no custom Postgres settings', async () => {
  const sql = await read('supabase/migrations/20261218090000_add_item_logging_shelves.sql');
  assert.doesNotMatch(sql, /\b(?:current_setting|set_config)\s*\(|\bset\s+media_room\./i);
  assert.match(sql, /primary key \(transaction_id, media_item_id\)/);
  assert.match(sql, /revoke all on schema media_activity_private from public, anon, authenticated, service_role/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /ctx\.transaction_id = pg_current_xact_id_if_assigned\(\)\s+and ctx\.media_item_id = membership\.media_item_id and ctx\.shelf_id = membership\.shelf_id/);
  assert.match(sql, /insert into media_activity_private\.add_item_context[\s\S]*created := public\.create_media_on_shelves[\s\S]*delete from media_activity_private\.add_item_context[\s\S]*created->>'replayed'/);
});

test('Add Item search caches queries and keeps same-numbered Film and TV matches separate', async (t) => {
  const { searchScreenTitles, loadScreenTitle } = await import('../src/media-write.js');
  const reads = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    reads.push([new URL(url).pathname, options.headers.Authorization, body]);
    return Response.json(body.screen_title_match ? { match: body.screen_title_match } : { matches: [] });
  });
  await Promise.all([
    searchScreenTitles('add-item-user', '  Space   Story '),
    searchScreenTitles('add-item-user', 'space story'),
  ]);
  const film = { type: 'film', tmdb_id: 42 };
  const television = { type: 'television', tmdb_id: 42 };
  await Promise.all([loadScreenTitle('add-item-user', film), loadScreenTitle('add-item-user', film)]);
  assert.deepEqual((await loadScreenTitle('add-item-user', television)).match, television);
  assert.deepEqual(reads, [
    ['/functions/v1/enrich-details', 'Bearer add-item-user', { screen_title_query: 'Space Story' }],
    ['/functions/v1/enrich-details', 'Bearer add-item-user', { screen_title_match: film }],
    ['/functions/v1/enrich-details', 'Bearer add-item-user', { screen_title_match: television }],
  ]);
});

test('selecting or clearing a title changes provider metadata and preserves unrelated Add Item fields', async () => {
  const { applyTitleMatch, clearTitleMatch } = await import('../src/add-item-title.js');
  const entered = { title: 'partial title', type: 'film', notes: 'my notes', owned: true, format: 'Blu-ray', star_rating: 4.5 };
  const television = { type: 'television', title: 'Space Story', year: 2026, poster_url: 'https://image.tmdb.org/t/p/w780/a.jpg',
    details: { runtime: 44, genres: ['Science Fiction', 'Drama'], creator: 'Sam', description: 'A space story.' } };
  const populated = applyTitleMatch(entered, television);
  assert.deepEqual(populated, { ...entered, title: 'Space Story', type: 'television', year: 2026, poster_url: television.poster_url,
    runtime: 44, genres: 'Science Fiction, Drama', creator: 'Sam', description: 'A space story.' });
  const edited = { ...populated, description: 'Edited description' };
  const film = applyTitleMatch(edited, { title: 'Other Story', type: 'film', year: 2025, details: { director: 'Alex' } }, television);
  assert.deepEqual(film, { ...entered, title: 'Other Story', type: 'film', year: 2025, director: 'Alex',
    poster_url: '', creator: '', genres: '', runtime: '', description: 'Edited description' });
  assert.deepEqual(clearTitleMatch(edited, television), { ...entered, title: 'Space Story', type: 'television',
    year: '', poster_url: '', creator: '', genres: '', runtime: '', description: 'Edited description' });
});

test('Add Item search is optional and saves screen identity with the existing shelf transactions', async () => {
  const [app, panel, edge, tmdb, migration] = await Promise.all([
    read('src/App.jsx'), read('src/AddItemTitleSearch.jsx'), read('supabase/functions/enrich-details/index.ts'),
    read('supabase/functions/_shared/tmdb-title-search.ts'), read('supabase/migrations/20261218070000_add_item_tmdb_identity.sql'),
  ]);
  const addDialog = app.slice(app.indexOf('function AddMediaDialog'), app.indexOf('function BulkImportDialog'));
  assert.match(addDialog, /accessToken && !importMode && \(\s*section === 'screen'/);
  assert.match(addDialog, /if \(selectedTitle\?\.type === item.type\) \{\s*if \(selectedTitle.tmdb_id\) item.external_ids = \{ tmdb: String\(selectedTitle.tmdb_id\) \}/);
  assert.match(addDialog, /await onSave\(item, shelfIds, priorityWatch, \{ form, loggedDate, selectedTitle, detailsOpen:/);
  assert.match(addDialog, /Enrich details/);
  assert.match(addDialog, /Enrich poster/);
  assert.match(panel, /request === version.current/);
  assert.match(panel, /match\?\.type !== candidate.type \|\| match\?\.\[provider.id\] !== selectedId/);
  assert.match(tmdb, /'search\/multi'/);
  assert.match(tmdb, /append_to_response: 'credits,' \+ tmdbShelfResponse\(endpoint\)/);
  assert.match(edge, /searchTmdbTitles[\s\S]*getTmdbTitle\(type, id, key\)[\s\S]*cacheTitleShelfMetadata\(result\)/);
  assert.match(migration, /draft\.star_rating,\s+case when draft\.type in \('film','television'\) then jsonb_strip_nulls/);
  assert.match(migration, /item_type::text, item_payload->'external_ids'/);
  assert.match(migration, /public\.change_media_shelf_memberships\(created.id, shelf_ids/);
  assert.match(migration, /public\.shelf_collaboration_is_active\(target_shelf_id,auth.uid\(\)\)/);
  assert.match(migration, /public\.reconcile_dated_shelf_positions\(target_shelf_id\)/);
});

test('enrichment cooldowns format seconds and account for elapsed time when the tab is idle', () => {
  assert.equal(formatEnrichmentCooldown(0), '0s');
  assert.equal(formatEnrichmentCooldown(1), '1s');
  assert.equal(formatEnrichmentCooldown(60), '1m 00s');
  assert.equal(formatEnrichmentCooldown(65.2), '1m 06s');
  assert.equal(formatEnrichmentCooldown(125), '2m 05s');
  assert.equal(enrichmentCooldownRemaining(65000, 0), 65);
  assert.equal(enrichmentCooldownRemaining(65000, 61999), 4);
  assert.equal(enrichmentCooldownRemaining(65000, 65000), 0);
  assert.equal(enrichmentCooldownRemaining(65000, 70000), 0);
});

test('batch and single-item enrichment display formatted server cooldowns and can retry', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const requests = [];
    globalThis.fetch = async (url, options) => {
      requests.push([new URL(url).pathname, options.method, options.headers.Authorization, JSON.parse(options.body)]);
      return new Response(JSON.stringify({ error: 'Please wait 125 seconds before enriching again.', retry_after: 125 }), { status: 429 });
    };
    for (const [kind, enrich] of [['poster', enrichSectionPosters], ['details', enrichSectionDetails]]) {
      await assert.rejects(
        () => enrich('example-token', 'collection', 'screen', 'library'),
        { status: 429, retryAfter: 125, message: 'Please wait 2m 05s before enriching again.' },
      );
      assert.deepEqual(requests.pop(), [`/functions/v1/enrich-${kind}`, 'POST', 'Bearer example-token', {
        collection_id: 'collection', library_id: 'library', enrich_section: 'screen',
      }]);
    }

    const draft = { type: 'film', title: 'Cooldown test', year: 2026 };
    const searches = [
      () => searchPosterCandidates('example-token', 'poster-cooldown-test'),
      () => searchDetailCandidates('example-token', 'details-cooldown-test'),
      () => searchDraftEnrichment('example-token', 'details', draft),
    ];
    globalThis.fetch = async () => new Response(JSON.stringify({ error: 'Please wait 65 seconds before enriching again.' }), { status: 429, headers: { 'Retry-After': '65' } });
    for (const search of searches) {
      await assert.rejects(search, { status: 429, retryAfter: 65, message: 'Please wait 1m 05s before enriching again.' });
    }

    let calls = 0;
    const response = { candidates: [{ title: 'Cooldown test' }] };
    globalThis.fetch = async () => {
      calls += 1;
      return new Response(JSON.stringify(response));
    };
    for (const search of searches) {
      assert.deepEqual(await search(), response);
      assert.deepEqual(await search(), response);
    }
    assert.equal(calls, searches.length);

    globalThis.fetch = async () => new Response(JSON.stringify({ error: 'Provider unavailable.' }), { status: 503 });
    await assert.rejects(
      () => enrichSectionDetails('example-token', 'collection', 'screen'),
      { status: 503, message: 'Provider unavailable.' },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('bulk imports are contextual, title-only, multi-shelf, and optimistic', async () => {
  const app = await read('src/App.jsx');
  const writes = await read('src/media-write.js');
  const styles = await read('src/public.css');
  const migration = await read('supabase/migrations/20260719010000_multi_shelf_bulk_import.sql');
  const dialog = app.slice(app.indexOf('function BulkImportDialog'), app.indexOf('function EditMediaDialog'));

  assert.match(app, /Bulk Import \{bulkImportTerminology\('film', currentLibrary\)\.heading\}/);
  assert.match(app, /Bulk Import \{bulkImportTerminology\('television', currentLibrary\)\.heading\}/);
  assert.match(app, /Bulk Import \{bulkImportTerminology\('book', currentLibrary\)\.heading\}/);
  assert.match(app, /Bulk Import \{bulkImportTerminology\('game', currentLibrary\)\.heading\}/);
  assert.match(dialog, /const importTerms = bulkImportTerminology\(type, terminology\)/);
  assert.match(dialog, /Bulk Import \{importTerms\.heading\}/);
  assert.match(dialog, /items\.length === 1 \? importTerms\.singular : importTerms\.plural/);
  assert.doesNotMatch(dialog, /OWNER-ONLY IMPORT|Destination shelf|year optional|Film \||TV \|/i);
  assert.match(dialog, /className="shelf-picker"/);
  assert.match(dialog, /shelfIds\.includes\(shelf\.shelf_id\)/);
  assert.match(app, /setBulkImportType\(null\);[\s\S]*bulkImportMedia\(/);
  assert.match(app, /database_id: `bulk-\$\{temporaryBatch\}-\$\{index\}`/);
  assert.match(writes, /rpc\/bulk_import_media_to_shelves/);
  assert.match(writes, /target_shelf_ids: shelfIds/);
  assert.match(styles, /\.bulk-import-dialog \.shelf-picker/);
  assert.match(migration, /target_shelf_ids uuid\[\]/);
  assert.match(migration, /foreach target_shelf_id in array target_shelf_ids/);
  assert.match(migration, /m\.type = item_type[\s\S]*lower\(trim\(m\.title\)\) = lower\(item_title\)/);
  assert.doesNotMatch(migration, /item_year|entry->>'year'/);
});

test('TMDB safely searches Film and Television with review-only year fallbacks', async () => {
  const details = await read('supabase/functions/enrich-details/index.ts');
  const poster = await read('supabase/functions/enrich-poster/index.ts');

  for (const edge of [details, poster]) {
    assert.match(edge, /type TmdbEndpoint = 'movie' \| 'tv'/);
    assert.match(edge, /\[preferred, preferred === 'tv' \? 'movie' : 'tv'\]/);
    assert.match(edge, /await tmdbSearch\(key, endpoint, [^)]+, item\.year\)/);
    assert.match(edge, /endpoint === 'tv' \? 'first_air_date_year' : 'primary_release_year'/);
    assert.match(edge, /year_fallback/);
    assert.match(edge, /candidate\.year_fallback && item\.year && candidate\.year !== item\.year/);
  }
  assert.match(details, /if \(manualReview\) \{[\s\S]*await tmdbSearch\(key, endpoint, item\.title\)/);
  assert.match(details, /providerCandidates\((?:item|effectiveItem), true\)/);
  assert.match(details, /TMDB Film/);
  assert.match(details, /TMDB Television/);
  assert.match(poster, /if \(strict\.length \|\| !item\.year\)/);
});

test('password recovery has a dedicated callback, private acknowledgement, and website signup redirect', async () => {
  const auth = await read('src/auth.js');
  const app = await read('src/App.jsx');

  assert.match(auth, /signup\?redirect_to=' \+ encodeURIComponent\(appAuthUrl\('signin'\)\)/);
  assert.match(auth, /recover\?redirect_to=' \+ encodeURIComponent\(appAuthUrl\('recovery'\)\)/);
  assert.equal(appSiteUrl(), 'https://c-kendrick.github.io/media-room/');
  assert.match(auth, /DEFAULT_PUBLIC_SITE_URL = 'https:\/\/c-kendrick\.github\.io\/media-room\/'/);
  assert.doesNotMatch(auth, /new URL\(import\.meta\.env\.BASE_URL, window\.location\.origin\)/);
  assert.match(auth, /params\.get\('type'\) !== 'recovery'/);
  assert.match(auth, /storeSession\(\{ access_token:/);
  assert.match(auth, /window\.history\.replaceState\(\{\}, '', appAuthUrl\('recovery'\)\)/);
  assert.match(app, />Forgot your password\?</);
  assert.match(app, /function RecoveryPasswordDialog/);
  assert.match(app, /updatePassword\(account\.session\.access_token,password\)/);
  assert.match(app, /If an account exists for that email, a recovery link has been sent\./);
  assert.doesNotMatch(app, /No account exists|email is not registered/i);
});

test('authenticated sessions can only attach the profile matching the Supabase Auth user', async () => {
  const auth = await read('src/auth.js');
  const kitId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const eddieId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  assert.equal(authenticatedProfilePath(kitId), `/rest/v1/profiles?select=id,username,display_name,role,approved_at,deactivated_at&id=eq.${kitId}&limit=1`);
  assert.deepEqual(selectAuthenticatedProfile({ id: kitId }, [{ id: kitId, username: 'kit' }]), { id: kitId, username: 'kit' });
  assert.throws(() => selectAuthenticatedProfile({ id: kitId }, [{ id: eddieId, username: 'eddie' }]), /could not be verified/);
  assert.throws(() => selectAuthenticatedProfile({ id: kitId }, []), /could not be verified/);
  assert.throws(() => authenticatedProfilePath('not-a-user-id'), /valid user identity/);
  assert.match(auth, /authRequest\('user', \{ method: 'GET', accessToken \}\)/);
  assert.doesNotMatch(auth, /profiles\?select=id,username,display_name,role,approved_at,deactivated_at&limit=1/);
  assert.match(auth, /const profile = await fetchProfile\(session\.access_token\);[\s\S]*storeSession\(session\)/);
  assert.match(auth, /catch \(error\) \{[\s\S]*storeSession\(null\);[\s\S]*throw error/);
});

test('collection and Main Watchlist titles live inside the dotted media controls', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  assert.match(app, /activeClub\.name \+ ' Club Page'/);
  assert.match(app, /function WatchlistTitle/);
  assert.match(app, /if \(clubs\.length <= 1\) return <h1>\{title\}<\/h1>/);
  assert.match(app, /media-command public-media-command dotted/);
  assert.match(app, /data\.mainWatchlist[\s\S]*<WatchlistTitle home=\{showClubHome\} title=\{mainWatchlistTitle\}/);
  assert.match(app, /<h1>\{data\.collectionTitle \|\| 'The media room'\}<\/h1>/);
  assert.doesNotMatch(app, /<PageHero|function PageHero|hero-stat|collectionStats\.queued|mirrored shelves/);
  assert.match(app, /<ListOrdered size=\{17\} \/>\{homeNavLabel\}<\/button>/);
  assert.match(app, /const selectedMainWatchlistClub = memberClubs\.find\([^\n]+\) \|\| memberClubs\[0\]/);
  assert.doesNotMatch(app, /My Watchlist/);
  assert.doesNotMatch(app, /className="main-watchlist-scope"/);
  assert.doesNotMatch(styles, /\.main-watchlist-scope/);
  assert.doesNotMatch(styles, /\.main-watchlist-nav/);
  assert.match(styles, /\.watchlist-title-selector/);
  assert.match(app, /document\.addEventListener\('pointerdown', closeOutside\)/);
  assert.match(app, /\(event\.key === 'Enter' \|\| event\.key === ' '\) && event\.target === summaryRef\.current/);
  assert.match(app, /event\.key === 'Escape' && selectorRef\.current\?\.open/);
  assert.match(app, /event\.key === 'ArrowDown' && event\.target === summaryRef\.current/);
  assert.match(app, /setAttribute\('aria-expanded', String\(Boolean\(selector\?\.open\)\)\)/);
  assert.match(app, /closeSelector\(true\); onChange\(club\.id\)/);
  assert.match(styles, /\.public-media-command\.has-title-control \.media-command-heading\{z-index:2\}/);
  assert.match(styles, /\.watchlist-title-menu\{[^}]*max-height:min\(420px,calc\(100dvh - 110px\)\);overflow-y:auto;overscroll-behavior:contain/);
  assert.match(styles, /\.public-media-command\.dotted:after/);
  assert.match(styles, /\.media-command-heading h1\{[^}]*color:var\(--brand-brown\)[^}]*font-family:var\(--brand-serif\)[^}]*font-size:30px/);
});

test('Share Collection always manages the signed-in owner collection and no duplicate Friends button remains', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /const \[ownCollection, setOwnCollection\] = useState\(null\)/);
  assert.match(app, /setOwnCollection\(collections\.find\(\(collection\) => collection\.owner_id === account\.profile\.id\) \|\| null\)/);
  assert.match(app, /const canShareCollection = Boolean\(account\?\.profile\?\.approved_at[\s\S]*&& ownCollection\)/);
  assert.doesNotMatch(app, /canShareCollection = Boolean\([^\n]*!sharedMode/);
  assert.match(app, /collectionId=\{ownCollection\.id\} collectionTitle=\{ownCollection\.title\}/);
  assert.doesNotMatch(app, /canAddFriend|addFriendFromCollection|friendTarget/);
  assert.doesNotMatch(app, />Friends<\/Button>/);
});

test('member identities use real names, stable themed avatars, and word-based Club initials', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  const christopher = { id: 'user-christopher', display_name: 'Christopher', username: 'c-kendrick' };
  assert.equal(personDisplayName(christopher), 'Christopher');
  assert.equal(personInitial(christopher), 'C');
  assert.equal(clubInitials('The Boys'), 'TB');
  assert.equal(clubInitials('Henchmen'), 'H');
  assert.equal(clubInitials('A Very Long Club Name'), 'AV');
  assert.equal(avatarToneClass(christopher), avatarToneClass({ ...christopher, display_name: 'Chris' }));
  assert.match(avatarToneClass(christopher), /^avatar-tone-[0-9]$/);
  assert.deepEqual(collectionOwnerIdentity({ owner_id: christopher.id, title: "Christopher's Collection" }, [], christopher), christopher);
  assert.equal(collectionOwnerIdentity({ owner_id: 'kit', title: "Kit’s Collection" }).display_name, 'Kit');
  assert.doesNotMatch(app, /display_name: 'You'/);
  assert.match(app, /className="current-user-label"> — You/);
  assert.match(app, /<ClubMonogram name=\{club\.name\}/);
  assert.match(app, /collectionOwnerIdentity\(collection, userHub\?\.users, account\?\.profile\)/);
  assert.match(app, /className=\{cls\('account-button', account && 'signed-in-account'\)\}/);
  assert.match(app, /<UserAvatar person=\{account\.profile\} size="account"/);
  assert.match(app, /className="account-identity"><UserAvatar person=\{account\.profile\} size="large"/);
  assert.match(styles, /@media\(max-width:760px\)\{[\s\S]*?\.share-collection-button,\.topbar-action-button,\.account-button\{width:40px!important;padding:0!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;gap:0!important\}/);
  assert.match(styles, /\.account-desktop-label\{display:none\}/);
  assert.match(styles, /\.avatar-tone-9 \{ background: #d6cec9; color: #514b47; \}/);
  assert.match(styles, /\.account-button \.user-avatar-account \{ width: 28px/);
});

test('all single-item additions require a shelf and foreign imports open and save optimistically', async () => {
  const app = await read('src/App.jsx');
  const data = await read('src/supabase-data.js');
  const styles = await read('src/public.css');
  const importFlow = app.slice(app.indexOf('{importDraft &&'), app.indexOf('{searchOpen &&'));
  const importSave = app.slice(app.indexOf('const saveImportedMedia'), app.indexOf('const canEditCollection'));
  assert.match(data, /collection_id: item\.collection_id/);
  assert.match(app, /selectedMediaCollectionId !== ownCollection\.id/);
  assert.match(app, /loadCompatibleShelves\(destinationCollectionId, libraries\.map\(\(library\) => library\.id\), accessToken\)/);
  assert.match(app, /sourceCollectionTitle=\{selectedSourceCollectionTitle\}/);
  assert.match(app, />Import to Your Collection<\/Button>/);
  assert.match(app, /setImportDraft\(\{[\s\S]*?libraries: \[\],[\s\S]*?shelvesLoading: true/);
  assert.match(app, /setSelectedMediaId\(null\);[\s\S]*?void loadImportDestination\(draftKey, ownCollection\.id, destinationSection(?:, selectedMedia\.database_id)?\)/);
  assert.match(app, /initialItem=\{importDraft\.item\}/);
  assert.match(app, /mediaForm\(initialItem \|\| \{\}, section === 'screen' \? 'film' : section\)/);
  assert.match(app, /if \(!shelfIds\.length \|\| shelfIds\.some\([^;\n]+setError\('Choose at least one shelf\.'/);
  assert.match(app, /disabled=\{saving \|\| loadingTitleDetails \|\| shelvesLoading \|\| importInspectionLoading \|\| Boolean\(shelvesError\) \|\| !shelfIds\.length\}/);
  assert.match(app, /fixedShelf \? 'Collaborative shelf' : 'Choose at least one shelf'/);
  assert.match(importFlow, /shelfLibraries=\{importDraft\.libraries\}/);
  assert.match(importSave, /draft\.shelves\.find\(\(shelf\) => shelf\.shelf_id === shelfIds\[0\]\)\?\.library_id/);
  assert.match(importSave, /createMediaOnShelves\(accessToken, \{ \.\.\.item, collection_id: destinationCollectionId, library_id: destinationLibraryId \}, shelfIds, placementPreview\)/);
  assert.match(importSave, /updateDestination\(\(media\) => \[\.\.\.media, temporaryItem\]\);\s*setImportDraft\(null\)/);
  assert.match(importSave, /The item could not be imported\./);
  assert.match(importSave, /media\.filter\(\(row\) => row\.database_id !== temporaryId\)/);
  assert.match(app, /ShelfMembershipDialog key=\{item\.database_id\} collectionTitle=\{sourceCollectionTitle\}/);
  assert.match(styles, /\.drawer-import-button\{[^}]*min-height:32px[^}]*background:transparent/);
  assert.doesNotMatch(styles, /\.drawer-import-button\{[^}]*background:#6f302d/);
  assert.doesNotMatch(importSave, /setMediaReaction|media_interest/);
});

test('signup email rate limits are friendly and only count down reliable server timing', async () => {
  const app = await read('src/App.jsx');
  assert.deepEqual(signupRateLimitDetails({ status: 429, retryAfter: 12.1 }), { limited: true, retryAfter: 13 });
  assert.deepEqual(signupRateLimitDetails({ code: 'over_email_send_rate_limit' }), { limited: true, retryAfter: 0 });
  assert.deepEqual(signupRateLimitDetails({ message: 'Email rate limit exceeded', retryAfter: -5 }), { limited: true, retryAfter: 0 });
  assert.deepEqual(signupRateLimitDetails({ status: 400, message: 'Username already exists' }), { limited: false, retryAfter: 0 });
  assert.match(app, /Signups are temporarily unavailable because the authentication email limit has been reached/);
  assert.match(app, /disabled=\{submitting \|\| \(registering && signupRetrySeconds > 0\)\}/);
  assert.match(app, /Try again in \$\{signupRetrySeconds\}s/);
  assert.doesNotMatch(app, /setSignupRetryUntil\(Date\.now\(\) \+ (?!retryAfter)/);
});

test('friend and Club access remains private, active-only, and RPC-managed', async () => {
  const migration = await read('supabase/migrations/20260719030000_friends_and_member_clubs.sql');
  const social = await read('src/social.js');
  assert.match(migration, /create table public\.friend_requests/);
  assert.match(migration, /create table public\.friendships/);
  assert.match(migration, /revoke all on public\.friend_requests from public, anon, authenticated/);
  assert.match(migration, /create or replace function public\.can_view_collection[\s\S]*public\.shares_club_with\(c\.owner_id\) or public\.are_friends\(c\.owner_id\)/);
  assert.match(migration, /p\.approved_at is not null and p\.rejected_at is null and p\.deactivated_at is null/);
  assert.match(migration, /mp\.approved_at is not null and mp\.rejected_at is null and mp\.deactivated_at is null/);
  assert.match(migration, /create or replace function public\.request_friend_from_share/);
  assert.match(migration, /l\.token=share_token and l\.enabled and public\.profile_is_active\(c\.owner_id\)/);
  assert.match(migration, /grant execute on function public\.list_user_hub\(\)[\s\S]*to authenticated/);
  assert.match(social, /rpc\(token, 'request_friend'/);
  assert.match(social, /rpc\(token, 'respond_friend_request'/);
  assert.match(social, /rpc\(token, 'unfriend'/);
});

test('each Club has an isolated Main Watchlist with personal fallback and distinct-person demand', async () => {
  const app = await read('src/App.jsx');
  const data = await read('src/supabase-data.js');
  const migration = await read('supabase/migrations/20260719030000_friends_and_member_clubs.sql');
  assert.match(app, /selectedMainWatchlistClub\?\.member_ids \|\| \[account\.profile\.id\]/);
  assert.match(app, /loadMediaSnapshot\(\{\s*fresh, collectionId: MAIN_WATCHLIST_ID, section: 'screen', accessToken, mainWatchlistOwnerIds, mainWatchlistClubId: clubId, (?:cataloguePreview: canonicalTitlesPreview, )?(?:identityEnabled: canonicalIdentityAvailable, )?(?:identityPreview: canonicalIdentityPreview, )?signal,\s*\}\)/);
  assert.match(app, /const selectedMainWatchlistClub = memberClubs\.find\([^\n]+\) \|\| memberClubs\[0\]/);
  assert.match(app, /clubs\.map\(\(club\) => <button/);
  assert.match(app, /if \(clubs\.length <= 1\) return <h1>\{title\}<\/h1>/);
  assert.doesNotMatch(app, /My Watchlist/);
  assert.match(data, /allowedOwnerIds = Array\.isArray\(ownerIds\) \? new Set\(ownerIds\) : null/);
  assert.match(data, /show_in_main_watchlist: 'eq\.true'/);
  assert.match(data, /if \(!interestedIdentities\.has\(identity\) && demand\.length < 2\) continue/);
  assert.doesNotMatch(data, /mirroredShelfCount/);
  assert.match(migration, /create or replace function public\.transfer_club_ownership/);
  assert.match(migration, /Transfer Club ownership before leaving/);
  assert.match(migration, /lower\(p\.username\) = 'christopher'/);
});

test('Users & Clubs uses accessible focused tabs, request states, search, and polished empty states', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  assert.match(app, /className="people-tabs" role="tablist"/);
  assert.match(app, /role="tab" aria-selected=\{activeTab === 'friends'\}/);
  assert.match(app, /role="tabpanel" className="people-panel"/);
  assert.match(app, /placeholder="Search approved users"/);
  assert.match(app, /Request sent<\/span><button className="secondary-button"/);
  assert.match(app, /function UserAvatar/);
  assert.match(app, /function ClubMonogram/);
  assert.match(app, /function HubEmpty/);
  assert.match(app, /dialog\.addEventListener\('keydown', trap\)/);
  assert.match(styles, /\.users-dialog\{width:min\(940px/);
  assert.match(styles, /@media\(max-width:760px\)[\s\S]*\.users-dialog\{width:100%!important;height:100dvh/);
  assert.doesNotMatch(app, /Invite approved user|Requested · Cancel/);
});

test('Club cards hide management until requested and owner actions confirm with optimistic rollback', async () => {
  const app = await read('src/App.jsx');
  const social = await read('src/social.js');
  const migration = await read('supabase/migrations/20260719040000_people_clubs_redesign.sql');
  assert.match(app, /expandedClubId === club\.id/);
  assert.match(app, /aria-expanded=\{expanded\}/);
  assert.match(app, /eligibleFriends = users\.filter\(\(user\) => user\.friend/);
  assert.match(app, /title: `Remove \$\{user\.display_name\} from \$\{club\.name\}\?`/);
  assert.match(app, /Previous membership restored/);
  assert.match(app, /title: `Transfer \$\{club\.name\} to \$\{target\?\.display_name\}\?`/);
  assert.match(app, /Ownership must be transferred before leaving/);
  assert.match(social, /rpc\(token, 'remove_club_member'/);
  assert.match(migration, /create or replace function public\.remove_club_member/);
  assert.match(migration, /Club owner access required/);
  assert.match(migration, /target_user_id=auth\.uid\(\).*Transfer ownership before leaving/);
  assert.match(migration, /not public\.are_friends\(target_user_id\)/);
  assert.match(migration, /pending_invitee_ids/);
});

test('media reactions share one identity across matching copies without joining remakes', () => {
  const original = { type: 'film', title: 'The Thing', year: 1982 };
  assert.equal(mediaReactionIdentity(original), mediaReactionIdentity({ type: 'movie', title: 'Thing!', year: 1982 }));
  assert.notEqual(mediaReactionIdentity(original), mediaReactionIdentity({ type: 'film', title: 'The Thing', year: 1951 }));
  assert.notEqual(mediaReactionIdentity(original), mediaReactionIdentity({ type: 'book', title: 'The Thing', year: 1982 }));

  const person = { id: 'person-a', username: 'alex', display_name: 'Alex' };
  const snapshot = { collectionId: 'visible', media: [
    { database_id: 'copy-a', type: 'film', title: 'The Thing', year: 1982, likes: [], priorities: [] },
    { database_id: 'copy-b', type: 'movie', title: 'Thing!', year: 1982, likes: [], priorities: [] },
    { database_id: 'remake', type: 'film', title: 'The Thing', year: 1951, likes: [], priorities: [] },
  ] };
  const liked = applyReactionToSnapshot(snapshot, snapshot.media[0], 'like', true, person);
  assert.deepEqual(liked.media.map((item) => item.likes.map((entry) => entry.id)), [['person-a'], ['person-a'], []]);
  assert.deepEqual(liked.media.map((item) => item.priorities), [[], [], []]);
  const rolledBack = applyReactionToSnapshot(liked, snapshot.media[0], 'like', false, person);
  assert.deepEqual(rolledBack.media.map((item) => item.likes), [[], [], []]);
});

test('Priority Stamp optimistic updates keep Interest badges and tooltips live', () => {
  const person = { id: 'person-a', username: 'alex', display_name: 'Alex' };
  const other = { id: 'person-b', username: 'sam', display_name: 'Sam' };
  const stamped = applyReactionToSnapshot({
    collectionId: 'visible',
    media: [{
      database_id: 'film-a',
      type: 'film',
      title: 'Alien',
      year: 1979,
      priorities: [],
      interestPriorities: [],
      watchDemand: [other],
      watchlistedBy: [other],
      demandCount: 0,
    }],
  }, { type: 'film', title: 'Alien', year: 1979 }, 'priority', true, person);

  assert.deepEqual(stamped.media[0].priorities.map((entry) => entry.id), ['person-a']);
  assert.deepEqual(stamped.media[0].interestPriorities.map((entry) => entry.id), ['person-a']);
  assert.deepEqual(stamped.media[0].watchDemand.map((entry) => entry.id), ['person-b', 'person-a']);
  assert.equal(stamped.media[0].demandCount, 2);
  assert.equal(priorityInterestPresentation({
    interestPeople: stamped.media[0].watchDemand,
    priorityPeople: stamped.media[0].interestPriorities,
    watchlistedPeople: stamped.media[0].watchlistedBy,
  }).count, 2);

  const unstamped = applyReactionToSnapshot(
    stamped,
    stamped.media[0],
    'priority',
    false,
    person,
  );
  assert.deepEqual(unstamped.media[0].priorities, []);
  assert.deepEqual(unstamped.media[0].interestPriorities, []);
  assert.deepEqual(unstamped.media[0].watchDemand.map((entry) => entry.id), ['person-b']);
  assert.equal(unstamped.media[0].demandCount, 0);

  const watchlistedStamp = applyReactionToSnapshot({
    collectionId: 'visible',
    media: [{
      ...stamped.media[0],
      priorities: [person],
      interestPriorities: [person],
      watchDemand: [person],
      watchlistedBy: [person],
      demandCount: 1,
    }],
  }, stamped.media[0], 'priority', false, person);
  assert.deepEqual(watchlistedStamp.media[0].watchDemand.map((entry) => entry.id), ['person-a']);
  assert.equal(watchlistedStamp.media[0].demandCount, 0);
});

test('likes and Priority Stamps are secure, private from share links, and preserve Watchlist maths', async () => {
  const app = await read('src/App.jsx');
  const data = await read('src/supabase-data.js');
  const styles = `${await read('src/media-layout.css')}\n${await read('src/public.css')}`;
  const migration = await read('supabase/migrations/20260719060000_media_reactions.sql');
  const loveBatchMigration = await read('supabase/migrations/20260719070000_batched_media_loves.sql');
  const secureShare = await read('supabase/migrations/20260719020000_revocable_collection_share_links.sql');
  const openShare = await read('supabase/migrations/20260719050000_open_public_collections.sql');

  assert.match(migration, /create table if not exists public\.media_reactions/);
  assert.match(migration, /drop trigger if exists media_reactions_set_updated_at/);
  assert.match(migration, /drop policy if exists "Signed-in viewers can read visible media reactions"/);
  assert.equal((migration.match(/m\.year::integer/g) || []).length, 2);
  assert.match(migration, /target\.year::integer/);
  assert.equal((migration.match(/media_reaction_work_key\(m\.type::text, m\.title, m\.year::integer\)/g) || []).length, 2);
  assert.match(migration, /media_reaction_work_key\(target\.type::text, target\.title, target\.year::integer\)/);
  assert.match(migration, /target_key, target\.type::text, target\.title, target\.year/);
  assert.match(migration, /primary key \(user_id, kind, work_key\)/);
  assert.match(migration, /reaction_kind not in \('like', 'priority'\)/);
  assert.match(migration, /not public\.profile_is_active\(auth\.uid\(\)\)/);
  assert.match(migration, /not public\.can_view_media_item\(target_media_item_id\)/);
  assert.match(migration, /reaction_kind = 'priority' and target\.type not in \('film', 'television'\)/);
  assert.match(migration, /if reaction_kind = 'priority'[\s\S]*public\.media_interest/);
  assert.match(migration, /grant select on public\.media_reactions to authenticated/);
  assert.doesNotMatch(migration, /grant select on public\.media_reactions to anon/);
  assert.doesNotMatch(migration, /create or replace function public\.can_view_collection/);
  assert.doesNotMatch(migration, /on public\.(collections|shelves|media_items|club_memberships) for/);
  assert.doesNotMatch(secureShare, /media_reactions/);
  assert.doesNotMatch(openShare, /media_reactions/);
  assert.match(loveBatchMigration, /create or replace function public\.set_media_love_batch\(reaction_changes jsonb\)/);
  assert.match(loveBatchMigration, /perform public\.set_media_reaction\([\s\S]*'like'/);
  assert.match(loveBatchMigration, /grant execute on function public\.set_media_love_batch\(jsonb\) to authenticated/);
  assert.match(loveBatchMigration, /revoke all on function public\.set_media_love_batch\(jsonb\) from public, anon/);

  assert.match(data, /const scopedReactions = reactions\.filter\(/);
  assert.match(data, /const interests = buildPriorityStampInterests\(allMediaItems, scopedReactions\)/);
  assert.match(app, /function ReactionButton/);
  assert.match(app, /const Icon = isLike \? Heart : Stamp/);
  assert.match(app, /const tooltip = isLike \? summary : priorityPresentation\.tooltip/);
  assert.match(app, /title=\{isLike \? tooltip : undefined\}/);
  assert.match(app, /`\$\{isLike \? 'Loved' : 'Priority Watch'\} by/);
  assert.doesNotMatch(app, /\bLiked\b|No likes yet|Added to your likes/);
  assert.match(app, /item\.priorities\?\.map\(\(person\) => <span className="card-interest"/);
  assert.match(app, /item\.priorities\?\.map\(\(person\) => <span className="interest-initial"/);
  assert.match(app, /applyReactionToSnapshot\(data, item, kind, enabled, person, canonicalIdentityAvailable\)/);
  assert.match(app, /Previous state restored/);
  assert.match(styles, /\.media-card-rating-row/);
  assert.match(styles, /\.reaction-button\.like-reaction\.active/);
  assert.match(app, /count > 0 && 'has-count'/);
  assert.match(styles, /\.media-card-rating-row \{[\s\S]*flex-wrap: wrap;[\s\S]*width: 100%;[\s\S]*max-width: 100%;/);
  assert.match(styles, /\.reaction-controls \{[\s\S]*flex: 0 0 auto;[\s\S]*flex-wrap: nowrap;[\s\S]*max-width: 100%;[\s\S]*margin-left: 0;/);
  assert.match(app, /const REACTION_WRAP_RELEASE_PX = 4/);
  assert.match(app, /function shelfNeedsUniformReactionWrap\(shelfElement, currentlyWrapped = false\)[\s\S]*getPropertyValue\('--reaction-inline-gap'\)[\s\S]*currentlyWrapped \? REACTION_WRAP_RELEASE_PX : -0\.5/);
  assert.match(app, /setUniformReactionWrap\(\(currentlyWrapped\) => shelfNeedsUniformReactionWrap\(shelfElement, currentlyWrapped\)\)/);
  assert.match(styles, /--reaction-inline-gap: 7px;[\s\S]*column-gap: var\(--reaction-inline-gap\)/);
  assert.match(app, /new ResizeObserver\(synchronizeReactionRows\)[\s\S]*querySelectorAll\('\.reaction-controls'\)/);
  assert.match(app, /uniformReactionWrap && 'uniform-reaction-wrap'/);
  assert.match(styles, /\.fixed-set-shelf\.uniform-reaction-wrap \.media-card-rating-row \{[\s\S]*flex-direction: column;/);
  assert.match(styles, /\.reaction-button\.has-count:not\(\.labelled\) \{[\s\S]*width: auto;[\s\S]*gap: 2px;/);
  const cardReactionCount = styles.slice(styles.indexOf('.reaction-button:not(.labelled) small'), styles.indexOf('.reaction-button[data-tooltip]'));
  assert.match(cardReactionCount, /position: static;[\s\S]*background: transparent;[\s\S]*color: #c43c3c;[\s\S]*font-size: 9px;/);
  assert.doesNotMatch(cardReactionCount, /position: absolute|top:|right:|border-radius: 6px/);
  assert.match(styles, /content: attr\(data-tooltip\)/);
  assert.match(styles, /white-space: pre-line;/);
  assert.match(styles, /\.drawer-status-actions \.reaction-controls\.labelled\{[^}]*justify-content:flex-start;[^}]*margin-left:0;/);
  assert.match(styles, /\.drawer-status-actions \.reaction-button\.labelled small\{[^}]*position:static;[^}]*height:auto;[^}]*border-radius:0;[^}]*background:transparent;[^}]*font-size:inherit;/);
});

test('Love changes debounce into an atomic last-state-wins batch with scoped rollback', async () => {
  const app = await read('src/App.jsx');
  const reactions = await read('src/media-reactions.js');
  assert.match(app, /const pendingLoves = useRef\(new Map\(\)\)/);
  assert.match(app, /pendingLoves\.current\.set\(identity/);
  assert.match(app, /const delay = Math\.min\(700 \+ \(loveActivityCount\.current \* 180\), 2_200\)/);
  assert.match(app, /window\.setTimeout\(\(\) => flushPendingLovesRef\.current\(\), delay\)/);
  assert.match(app, /setMediaLoveBatch\(accessToken, batch\)/);
  assert.match(app, /loveFlushChain\.current = loveFlushChain\.current[\s\S]*\.then\(\(\) => (?:canonicalIdentityPreview \? setMediaLoveBatch\(accessToken, batch, true\) : )?setMediaLoveBatch\(accessToken, batch\)\)/);
  assert.match(app, /loveVersions\.current\.get\(change\.identity\) !== change\.version/);
  assert.match(app, /updateLoveSnapshots\(change\.item, change\.initialEnabled, person\)/);
  assert.match(app, /document\.visibilityState === 'hidden'/);
  assert.match(reactions, /body: (?:identityPreview \? \{ reaction_changes: reactions, identity_preview: true \} : )?\{ reaction_changes: reactions \}/);
});

test('the user directory leads the Friends tab and admins opt in to Admin view', async () => {
  const app = await read('src/App.jsx');
  const friendsPanel = app.slice(app.indexOf('id="friends-panel"'), app.indexOf('id="clubs-panel"'));
  assert.ok(friendsPanel.indexOf('DIRECTORY') < friendsPanel.indexOf('REQUESTS'));
  assert.match(app, /const \[viewAsAdmin, setViewAsAdmin\] = useState\(false\)/);
  assert.match(app, /onSignedIn=\{\(nextAccount\) => \{[\s\S]*setViewAsAdmin\(false\)/);
  assert.match(app, /View as Admin/);
  assert.match(app, /personDisplayName\(account\.profile\)\}\{viewAsAdmin \? ' - Admin view' : ''\}/);
  assert.match(app, /account\.profile\?\.role === 'admin' && viewAsAdmin && <Button onClick=\{onManageUsers\}>User Management<\/Button>/);
  assert.match(app, /account\.profile\?\.role === 'admin' && viewAsAdmin \? 'Administrator account'/);
  assert.doesNotMatch(app, /Member view/);
});

test('mobile page width is constrained while poster shelves keep their own horizontal scrolling', async () => {
  const globalStyles = await read('src/styles.css');
  const publicStyles = await read('src/public.css');
  const mediaStyles = await read('src/media-layout.css');

  assert.match(globalStyles, /html\{max-width:100%;overflow-x:clip/);
  assert.match(globalStyles, /body,#root\{width:100%;max-width:100%;overflow-x:clip\}/);
  assert.match(globalStyles, /\.app-shell\{width:100%;max-width:100%;[\s\S]*overflow-x:clip/);
  assert.match(publicStyles, /\.collection-tools\{min-width:0;align-items:stretch;flex-direction:column\}/);
  assert.match(publicStyles, /\.modal-layer\{padding:12px;overflow-y:auto\}/);
  assert.match(publicStyles, /\.modal-layer>\.media-edit-dialog,[\s\S]*width:100%!important;max-width:100%!important;max-height:calc\(100dvh - 24px\)/);
  assert.match(publicStyles, /\.users-dialog\{width:100%!important;height:100dvh/);
  assert.match(mediaStyles, /\.poster-track \{[\s\S]*overflow-x: auto;/);
  assert.match(mediaStyles, /@media \(max-width: 760px\)[\s\S]*\.media-drawer \{[\s\S]*width: 100%;/);
  assert.doesNotMatch(mediaStyles, /@media \(max-width: 760px\)[\s\S]*\.media-drawer \{[\s\S]*width: 100vw;/);
});

test('mobile shelves and two-row search results share three-card sizing without sacrificing collision safety', async () => {
  const app = await read('src/App.jsx');
  const mediaStyles = await read('src/media-layout.css');

  assert.match(mediaStyles, /--mobile-media-card-width: clamp\(82px, calc\(\(100vw - 76px\) \/ 3\), 108px\)/);
  assert.match(mediaStyles, /--shelf-card-min: var\(--mobile-media-card-width\)/);
  assert.match(mediaStyles, /\.media-page \.media-search-results \{[^}]*padding: 12px 4px 15px;/);
  assert.match(mediaStyles, /\.media-search-results \.search-results-grid \{[\s\S]*grid-auto-flow: column;[\s\S]*grid-auto-columns: var\(--mobile-media-card-width\);[\s\S]*overflow-x: auto;[\s\S]*overflow-y: hidden;/);
  assert.match(mediaStyles, /\.search-results-grid \.media-card \{[\s\S]*container: shelf-card \/ inline-size;/);
  assert.match(mediaStyles, /@container shelf-card \(max-width: 110px\)[\s\S]*\.star-half \{ width: 5\.5px;[\s\S]*\.reaction-button \{ width: 16px;/);
  assert.match(mediaStyles, /@container shelf-card \(max-width: 90px\)[\s\S]*\.star-half \{ width: 4\.5px;[\s\S]*\.reaction-button \{ width: 14px;/);
  assert.match(mediaStyles, /@container shelf-card \(max-width: 76px\)[\s\S]*\.star-half \{ width: 3px/);
  assert.match(mediaStyles, /@container shelf-card \(max-width: 56px\)[\s\S]*flex-direction: column/);
  assert.match(mediaStyles, /grid-template-rows: repeat\(2, auto\)/);
  assert.match(app, /shelfNeedsUniformReactionWrap[\s\S]*starWidth \+ reactionWidth \+ inlineGap > row\.clientWidth/);
  assert.match(app, /uniformReactionWrap && 'uniform-reaction-wrap'/);
});

test('reaction identities are visible only to self, Friends, and shared Club members', async () => {
  const migration = await read('supabase/migrations/20260720010000_restrict_media_reaction_visibility.sql');
  assert.match(migration, /create or replace function public\.can_view_media_reaction\(target_user_id uuid\)/);
  assert.match(migration, /target_user_id = auth\.uid\(\)/);
  assert.match(migration, /public\.are_friends\(target_user_id\)/);
  assert.match(migration, /public\.shares_club_with\(target_user_id\)/);
  assert.doesNotMatch(migration, /can_view_collection|is_kit_profile|is_admin/);
  assert.match(migration, /revoke all on function public\.can_view_media_reaction\(uuid\) from public, anon/);
  assert.match(migration, /grant execute on function public\.can_view_media_reaction\(uuid\) to authenticated/);
});

test('media filters live in an Advanced Search dialog and mobile top-bar icons are centred', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  assert.match(app, /function AdvancedSearchDialog/);
  assert.match(app, /aria-labelledby="advanced-search-title"/);
  assert.match(app, /<div className="media-search-row">[\s\S]*Advanced Search/);
  assert.doesNotMatch(app, /<div className=\{cls\('media-filters'/);
  assert.match(app, /advancedSearchOpen && <AdvancedSearchDialog[\s\S]*<MultiSelect label="All lists"/);
  assert.match(styles, /\.advanced-filter-grid\{display:grid/);
  assert.match(styles, /@media\(max-width:760px\)[\s\S]*?\.media-search-row\{grid-template-columns:minmax\(0,1fr\) 40px\}/);
  assert.match(styles, /\.media-search-row>\.media-search\{grid-column:1;grid-row:1\}/);
  assert.match(styles, /\.media-search-row>\.advanced-search-trigger\{grid-column:2;grid-row:1;min-width:0\}/);
  assert.doesNotMatch(styles, /@media\(max-width:1200px\) and \(min-width:761px\)[\s\S]*?\n\s*\.media-search\{grid-column:1\/-1!important\}/);
  assert.doesNotMatch(styles, /\.media-tabs(?:[.{:\s])|\.media-filters(?:[.{:\s])/);
  assert.match(styles, /\.share-collection-button,\.topbar-action-button,\.account-button\{[^}]*display:inline-flex!important;align-items:center!important;justify-content:center!important;gap:0!important/);
});

test('signed-in navigation is remembered safely without persisting shared-link destinations', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /const LAST_PAGE_KEY_PREFIX = 'media-room:last-page:'/);
  assert.match(app, /readLastPage\(account\.profile\.id\)/);
  assert.match(app, /const \[collectionsReadyFor, setCollectionsReadyFor\] = useState\(null\)/);
  assert.match(app, /const requestedAccountScope = accountScope/);
  assert.match(app, /setCollectionsReadyFor\(requestedAccountScope\)/);
  assert.match(app, /const collectionsPending = collectionsReadyFor !== accountScope/);
  assert.match(app, /displayedCollections\.some\(\(collection\) => collection\.id === remembered\?\.collectionId\)/);
  assert.match(app, /if \(!sharedMode\) writeLastPage\(tv \? `tv:\$\{accountScope\}` : account\?\.profile\?\.id, nextCollectionId, 'screen'\)/);
  assert.match(app, /initialSection=\{rememberedSection\.current\}/);
  assert.match(app, /onSectionChange=\{\(section\) => \{ rememberedSection\.current = section; if \(!sharedMode\) writeLastPage/);
});

test('initial opening progresses from branding to a responsive skeleton without affecting page navigation', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  assert.match(app, /function InitialLoadingScreen\(\) \{[\s\S]*?const \[stage, setInitialLoadStage\] = useState/);
  assert.match(app, /Opening Kit’s Media Room…/);
  assert.match(app, /setInitialLoadStage\('skeleton'\),\s*1200/);
  assert.match(app, /setInitialLoadStage\('detailed'\),\s*1600/);
  assert.match(app, /const initialLoading = loading \|\| authLoading \|\| collectionsLoading/);
  assert.match(app, /if \(initialLoading\) \{\s*return <InitialLoadingScreen \/>/);
  const screen = app.slice(app.indexOf('function InitialLoadingScreen'), app.indexOf('function SectionLoadingState'));
  assert.match(screen, /window\.clearTimeout\(skeletonTimer\);\s*window\.clearTimeout\(detailTimer\)/);
  assert.equal((app.match(/setInitialLoadStage\(/g) || []).length, 2);
  assert.match(app, /<main className=\{cls\(collectionLoading && 'collection-loading'\)\}/);
  assert.match(styles, /\.initial-skeleton\{[^}]*grid-template-columns:186px minmax\(0,1fr\)[^}]*overflow:hidden/);
  assert.match(styles, /\.initial-skeleton\.is-detailed \.skeleton-detail\{opacity:1;transform:none\}/);
  assert.match(styles, /@media\(max-width:760px\)\{[\s\S]*?\.initial-skeleton\{grid-template-columns:1fr\}/);
  assert.match(styles, /@media\(prefers-reduced-motion:reduce\)/);
});

test('collection loading is library-scoped, persistent, and free of unrelated startup prefetches', async () => {
  const app = await read('src/App.jsx');
  const data = await read('src/supabase-data.js');
  const cache = await read('src/section-cache.js');
  const migration = await read('supabase/migrations/20260720030000_responsive_section_rpc.sql');

  assert.match(app, /section: rememberedSection\.current/);
  assert.match(app, /memory\?\.loadedSections\?\.includes\(section\)/);
  assert.match(app, /sectionRequests\.current\.run/);
  assert.match(app, /readCachedSection\(\{ accountScope, collectionId: requestedCollectionId, libraryId \}\)/);
  assert.doesNotMatch(app, /warmCollectionFromNav|startupKitRequest/);
  assert.match(app, /selectedLibraryReady[\s\S]*sectionRequests\.current\.requests\.size > 0[\s\S]*scheduleIdle/);
  assert.doesNotMatch(app, /for \(const collection of displayedCollections\)/);
  assert.doesNotMatch(app, /for \(const section of MEDIA_SECTIONS\)[\s\S]*loadedSections\?\.includes\(section\)/);
  assert.match(app, /setOwnCollection\(collections\.find/);
  assert.match(cache, /indexedDB\.open\(DATABASE_NAME, SECTION_CACHE_VERSION\)/);
  assert.match(cache, /accountScope/);
  assert.match(cache, /snapshot\?\.storage === 'supabase' && snapshot\.collectionId && !snapshot\.shared/);
  assert.match(data, /target_section: section/);
  assert.match(data, /section: 'eq\.' \+ section/);
  assert.match(migration, /create or replace function public\.load_collection_section/);
  assert.match(migration, /where case target_section/);
  assert.match(migration, /if payload is null or auth\.uid\(\) is null/);
  assert.doesNotMatch(migration, /grant select on public\.media_reactions to anon/);
  assert.match(data, /Never turn a failed reaction read into an empty successful snapshot/);
});

test('Main Watchlist uses an account-and-club-scoped stale cache with a progressive loading state', async () => {
  const app = await read('src/App.jsx');
  const data = await read('src/supabase-data.js');
  const layout = await read('src/media-layout.css');
  const snapshot = {
    storage: 'supabase', collectionId: 'main-watchlist', mainWatchlist: true,
    loadedSections: ['screen'], mediaShelves: [], media: [],
  };

  assert.equal(canPersistSnapshot(snapshot), true);
  assert.equal(sectionSnapshot(snapshot, 'screen')?.mainWatchlist, true);
  assert.match(app, /const mainWatchlistCacheScope = `main-watchlist:\$\{mainWatchlistScopeKey\}`/);
  assert.match(app, /mainWatchlistMemoryScope\.current === mainWatchlistScopeKey/);
  assert.match(app, /scope: targetCollectionId === MAIN_WATCHLIST_ID \? mainWatchlistCacheScope : 'collection'/);
  assert.match(app, /setCollectionLoading\(!cached\)/);
  assert.match(app, /const fetchMainWatchlist = \(\{ fresh = false \} = \{\}\) =>/);
  assert.match(app, /selectedLibraryReady[\s\S]*scheduleIdle\(\(\) => \{[\s\S]*fetchMainWatchlist\(\)/);
  assert.match(app, /<SectionLoadingState branded=\{data\.mainWatchlist\} label=\{homeNavLabel\} \/>/);
  assert.match(app, /Opening \{label\}…/);
  assert.match(layout, /\.watchlist-loading-brand/);
  assert.match(layout, /\.watchlist-loading-skeleton\.is-detailed/);
  assert.match(data, /const \[collections, \{ shelves, memberships \}, publicProfiles, reactions, allInterestRows\] = await Promise\.all/);
  assert.match(data, /loadPublicCollections\(\{ \.\.\.options, ownerIds: scopedOwnerIds \}\)/);
  assert.match(data, /user_id: 'in\.\(' \+ scopedOwnerIds\.join\(','\) \+ '\)'/);
  assert.doesNotMatch(data, /candidateMemberships|candidateMediaItems/);
});

test('section snapshot merging keeps visited tabs and cached drawer details', () => {
  const current = {
    collectionId: 'collection-a', loadedSections: ['screen'], detailedSections: [],
    collectionDescriptions: { screen: 'Screen' },
    mediaShelves: [{ shelf_id: 'screen-shelf', section: 'screen' }],
    media: [{ database_id: 'screen-item', type: 'film', description: 'Cached', details_loaded: true }],
  };
  const books = {
    collectionId: 'collection-a', loadedSections: ['book'],
    collectionDescriptions: { book: 'Books' },
    mediaShelves: [{ shelf_id: 'book-shelf', section: 'book' }],
    media: [{ database_id: 'book-item', type: 'book', details_loaded: false }],
  };
  const merged = mergeSectionSnapshot(current, books);
  assert.deepEqual(merged.loadedSections, ['screen', 'book']);
  assert.deepEqual(merged.mediaShelves.map((row) => row.shelf_id), ['screen-shelf', 'book-shelf']);
  assert.equal(merged.media.find((row) => row.database_id === 'screen-item').description, 'Cached');
});

test('background library loading preserves the visible library selection', () => {
  const current = {
    collectionId: 'collection-a',
    selectedLibrary: { id: 'film', type: 'screen', name: 'Film & TV' },
    loadedLibraries: ['film'],
    loadedSections: ['screen'],
    detailedLibraries: ['film'],
    collectionDescriptions: {},
    libraries: [
      { id: 'film', type: 'screen', name: 'Film & TV' },
      { id: 'books', type: 'book', name: 'Books' },
    ],
    mediaShelves: [{ shelf_id: 'film-shelf', library_id: 'film', section: 'screen' }],
    media: [{ database_id: 'film-item', library_id: 'film', type: 'film' }],
  };
  const backgroundBooks = {
    ...current,
    selectedLibrary: { id: 'books', type: 'book', name: 'Books' },
    loadedLibraries: ['books'],
    loadedSections: ['book'],
    detailedLibraries: ['books'],
    mediaShelves: [{ shelf_id: 'book-shelf', library_id: 'books', section: 'book' }],
    media: [{ database_id: 'book-item', library_id: 'books', type: 'book' }],
  };

  const merged = mergeSectionSnapshot(current, backgroundBooks);
  assert.equal(merged.selectedLibrary.id, 'film');
  assert.deepEqual(merged.loadedLibraries, ['film', 'books']);
  assert.deepEqual(merged.detailedLibraries, ['film', 'books']);
  assert.deepEqual(merged.mediaShelves.map((row) => row.shelf_id), ['film-shelf', 'book-shelf']);
});

test('invalidating a moved shelf destination forces its next library load to refresh', () => {
  const snapshot = {
    loadedLibraries: ['books', 'comics', 'games'],
    detailedLibraries: ['books', 'comics'],
  };
  const invalidated = invalidateLibrarySnapshot(snapshot, 'comics');
  assert.deepEqual(invalidated.loadedLibraries, ['books', 'games']);
  assert.deepEqual(invalidated.detailedLibraries, ['books']);
  assert.deepEqual(snapshot.loadedLibraries, ['books', 'comics', 'games']);
});

test('library loading transitions never confuse pending or failed reads with a genuine empty library', () => {
  assert.equal(libraryViewState({
    request: { status: 'loading' },
    hasData: false,
    confirmedLoaded: false,
  }), 'loading');
  assert.equal(libraryViewState({
    request: { status: 'restoring' },
    hasData: false,
    confirmedLoaded: false,
  }), 'loading');
  assert.equal(libraryViewState({
    request: { status: 'success' },
    hasData: false,
    confirmedLoaded: true,
  }), 'empty');
  assert.equal(libraryViewState({
    request: { status: 'error', error: 'Network failed' },
    hasData: false,
    confirmedLoaded: false,
  }), 'error');
  assert.equal(libraryViewState({
    request: { status: 'loading' },
    hasData: true,
    confirmedLoaded: true,
  }), 'content');
  assert.equal(libraryViewState({
    request: { status: 'error', error: 'Refresh failed' },
    hasData: true,
    confirmedLoaded: true,
  }), 'content-error');
});

test('library request deduplication is scoped and stale out-of-order completions cannot publish', async () => {
  const registry = new ScopedRequestRegistry({ timeoutMs: 0 });
  const published = [];
  let resolveOld;
  let resolveNew;
  let resolveOther;
  const old = registry.run('user-a:collection-a:films', () => new Promise((resolve) => { resolveOld = resolve; }), {
    onResolve: (value) => published.push(value),
  });
  const duplicate = registry.run('user-a:collection-a:films', () => Promise.resolve('duplicate'));
  assert.equal(duplicate, old);
  const other = registry.run('user-a:collection-a:books', () => new Promise((resolve) => { resolveOther = resolve; }), {
    onResolve: (value) => published.push(value),
  });
  const replacement = registry.run('user-a:collection-a:films', () => new Promise((resolve) => { resolveNew = resolve; }), {
    supersede: true,
    onResolve: (value) => published.push(value),
  });

  resolveNew('new films');
  resolveOther('books');
  await Promise.all([replacement, other]);
  resolveOld('stale films');
  await old;

  assert.deepEqual(published, ['new films', 'books']);
  assert.equal(registry.requests.size, 0);
  assert.notEqual(
    libraryRequestKey('user-a', 'collection-a', 'films'),
    libraryRequestKey('user-b', 'collection-a', 'films'),
  );
  assert.notEqual(
    libraryRequestKey('user-a', 'collection-a', 'films'),
    libraryRequestKey('user-a', 'collection-b', 'films'),
  );
});

test('rapid library switching selects only the requested library and cache snapshots stay isolated', () => {
  const snapshot = {
    storage: 'supabase',
    collectionId: 'collection-a',
    libraries: [
      { id: 'films', name: 'Film & TV', type: 'screen' },
      { id: 'books', name: 'Books', type: 'book' },
    ],
    selectedLibrary: { id: 'films', name: 'Film & TV', type: 'screen' },
    loadedLibraries: ['films', 'books'],
    detailedLibraries: [],
    mediaShelves: [
      { shelf_id: 'film-shelf', library_id: 'films' },
      { shelf_id: 'book-shelf', library_id: 'books' },
    ],
    media: [
      { database_id: 'film', library_id: 'films', lists: ['film-shelf'], list_positions: { 'film-shelf': 1 } },
      { database_id: 'book', library_id: 'books', lists: ['book-shelf'], list_positions: { 'book-shelf': 1 } },
    ],
  };
  const booksSelected = selectLibrarySnapshot(snapshot, 'books');
  const filmsSelected = selectLibrarySnapshot(booksSelected, 'films');
  assert.equal(booksSelected.selectedLibrary.id, 'books');
  assert.equal(filmsSelected.selectedLibrary.id, 'films');

  const booksCache = librarySnapshot(snapshot, 'books');
  const filmsCache = librarySnapshot(snapshot, 'films');
  assert.deepEqual(booksCache.mediaShelves.map((row) => row.shelf_id), ['book-shelf']);
  assert.deepEqual(booksCache.media.map((row) => row.database_id), ['book']);
  assert.deepEqual(filmsCache.mediaShelves.map((row) => row.shelf_id), ['film-shelf']);
  assert.deepEqual(filmsCache.media.map((row) => row.database_id), ['film']);
});

test('authenticated startup and Main Watchlist navigation do not initialise collection library caches', async () => {
  const app = await read('src/App.jsx');
  assert.doesNotMatch(app, /loadSection\(remembered\.section/);
  assert.match(app, /selectedLibraryReady[\s\S]*sectionRequests\.current\.requests\.size > 0[\s\S]*fetchMainWatchlist/);
  assert.match(app, /initialLibraryId[\s\S]*readLastLibrary\(targetCollectionId\)/);
  assert.match(app, /selectLibrarySnapshot\(scopedSnapshot, initialLibraryId\)/);
  assert.match(app, /const requestKey = libraryRequestKey\(accountScope, targetCollectionId, libraryId \|\| section\)/);
  assert.match(app, /mediaRoomNavigation: \{ collectionId: requestedCollectionId, libraryId, section:/);
  assert.match(app, /window\.addEventListener\('popstate', restoreNavigation\)/);
  assert.match(app, /loadLibrary\(routeLibraryId, \{ collection: route\.collectionId \}\)/);
  assert.match(app, /role="alert"[\s\S]*onRetryLibrary/);
  assert.match(app, /loadView === 'empty'[\s\S]*Create a shelf in \$\{currentLibrary\?\.name \|\| 'this library'\}/);
});

test('section snapshot merging is idempotent and heals cache-network duplicates', async () => {
  const app = await read('src/App.jsx');
  const screen = {
    collectionId: 'collection-a', loadedSections: ['screen'], detailedSections: [],
    collectionDescriptions: { screen: 'Screen' },
    mediaShelves: [{ shelf_id: 'screen-shelf', section: 'screen' }],
    media: [{ database_id: 'screen-item', item_id: 'screen-item', type: 'film' }],
  };
  const books = {
    collectionId: 'collection-a', loadedSections: ['book'], detailedSections: [],
    collectionDescriptions: { book: 'Books' },
    mediaShelves: [{ shelf_id: 'book-shelf', section: 'book' }],
    media: [{ database_id: 'book-item', item_id: 'book-item', type: 'book' }],
  };
  const combined = mergeSectionSnapshot(screen, books);
  const repeated = mergeSectionSnapshot(combined, combined);
  const corrupted = {
    ...repeated,
    mediaShelves: [...repeated.mediaShelves, ...repeated.mediaShelves],
    media: [...repeated.media, ...repeated.media],
  };
  const healed = mergeSectionSnapshot(corrupted, books);

  assert.deepEqual(repeated.mediaShelves.map((row) => row.shelf_id), ['screen-shelf', 'book-shelf']);
  assert.deepEqual(repeated.media.map((row) => row.database_id), ['screen-item', 'book-item']);
  assert.deepEqual(healed.mediaShelves.map((row) => row.shelf_id), ['screen-shelf', 'book-shelf']);
  assert.deepEqual(healed.media.map((row) => row.database_id), ['screen-item', 'book-item']);
  assert.match(app, /onResolve: \(loaded\) => mergeLoadedSection\(targetCollectionId, loaded\)/);
});

test('opening poster hints are limited to same-origin and TMDB image URLs', () => {
  const page = { baseUrl: 'https://media.example/rooms/', origin: 'https://media.example' };
  assert.equal(openingPosterPreloadUrl('../art/a.jpg', page), 'https://media.example/art/a.jpg');
  assert.equal(openingPosterPreloadUrl('https://image.tmdb.org/t/p/w342/poster.jpg', page), 'https://image.tmdb.org/t/p/w342/poster.jpg');
  assert.equal(openingPosterPreloadUrl('http://image.tmdb.org/t/p/w342/poster.jpg', page), null);
  assert.equal(openingPosterPreloadUrl('https://image.tmdb.org.custom.example/poster.jpg', page), null);
  assert.equal(openingPosterPreloadUrl('https://user@image.tmdb.org/poster.jpg', page), null);
  assert.equal(openingPosterPreloadUrl('blob:https://media.example/art', page), null);
  assert.equal(openingPosterPreloadUrl('https://[', page), null);
  assert.equal(openingPosterPreloadUrl('', page), null);
});

test('drawer detail requests deduplicate in flight without retaining stale results', async () => {
  const app = await read('src/App.jsx');
  const layout = await read('src/media-layout.css');
  const posterObserver = await read('src/poster-observer.js');
  assert.match(app, /detailRequests\.current\.get\(mediaItemId\)/);
  assert.match(app, /loadMediaDetails\(\{ mediaItemId, accessToken \}\)/);
  assert.match(app, /detailRequests\.current\.get\(mediaItemId\) === request/);
  assert.match(app, /sectionDetailRequests\.current\.get\(requestKey\) === request/);
  assert.match(app, /details_loaded: true/);
  assert.match(app, /setPosterCandidates\(null\);[\s\S]*setPosterReviewOpen\(false\);[\s\S]*\}, \[item\.database_id\]\)/);
  assert.match(app, /currentItemId\.current === requestedItemId/);
  assert.match(app, /function ProgressivePoster/);
  assert.match(app, /observeNearbyPoster/);
  assert.match(app, /eagerPoster=\{eagerPosters && segmentIndex === 0\}/);
  assert.match(posterObserver, /POSTER_PREFETCH_MARGIN = '1400px 500px'/);
  assert.match(posterObserver, /REDUCED_DATA_POSTER_PREFETCH_MARGIN = '360px 160px'/);
  assert.match(app, /loading=\{eager \? 'eager' : 'lazy'\}/);
  assert.match(app, /fetchPriority=\{eager \? 'high' : 'auto'\}/);
  assert.match(app, /function cardPosterUrl/);
  assert.match(app, /\/t\/p\/w342\//);
  assert.match(layout, /content-visibility: auto/);
  assert.match(layout, /contain-intrinsic-size: auto 720px/);
});

test('Social coalesces pending lookups for the same account and item and rechecks access on reopening', async (t) => {
  const response = { average_rating: null, love_count: 0, priority_count: 0, activity: [] };
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).pathname, '/rest/v1/rpc/load_media_social');
    assert.equal(options.cache, 'no-store');
    assert.ok(['Bearer first-account', 'Bearer second-account'].includes(options.headers.Authorization));
    assert.deepEqual(JSON.parse(options.body), { target_media_item_id: 'item-id' });
    return new Response(JSON.stringify(response));
  });
  const first = loadMediaSocial('first-account', 'item-id');
  assert.equal(loadMediaSocial('first-account', 'item-id'), first);
  const second = loadMediaSocial('second-account', 'item-id');
  assert.notEqual(first, second);
  assert.deepEqual(await Promise.all([first, second]), [response, response]);
  assert.equal(fetch.mock.callCount(), 2);
  assert.deepEqual(await loadMediaSocial('first-account', 'item-id'), response);
  assert.equal(fetch.mock.callCount(), 3);
});

test('Social uses the desktop information column and preserves the separate mobile view', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/media-social.css');
  assert.match(app, /inlineSocialOpen && <section className="item-social-inline"[^>]*>\{socialView\}<\/section>/);
  assert.match(app, /mobileSocialOpen && <MobileMediaSocial[^>]*>\{socialView\}<\/MobileMediaSocial>/);
  assert.match(app, /!mobile && <button[^>]*onClick=\{onBack\}[^>]*>[^\n]*Back to item/);
  assert.match(app, /person\.id === currentUserId && <span className="item-social-you">You<\/span>/);
  assert.match(app, /<p>No activity from friends yet<\/p>/);
  assert.match(styles, /\.item-social-inline\s*\{[^}]*contain: size;/);
});

test('static fallback snapshots cannot trigger live-only search or background requests', async () => {
  const [app, dataSource, cache] = await Promise.all([
    read('src/App.jsx'),
    read('src/data.js'),
    read('src/section-cache.js'),
  ]);
  assert.match(dataSource, /withStaticLibraries\(await response\.json\(\)\),\s*[\s\S]*storage: 'static'/);
  assert.match(app, /const prepareCollection[\s\S]*?current\?\.storage !== 'supabase'/);
  assert.match(app, /data\.storage !== 'supabase'/);
  assert.doesNotMatch(app, /startupKitRequest|warmCollectionFromNav/);
  assert.match(app, /data\?\.loadedSections\?\.includes\(rememberedSection\.current\)/);
  assert.match(cache, /SECTION_CACHE_VERSION = 10/);
});

test('TV reuses the last three library indexes within a snapshot and keeps search and shelf membership distinct', () => {
  const screen = { id: 'film', type: 'screen' };
  const book = { id: 'books', type: 'book' };
  const shelves = [
    { shelf_id: 'a', library_id: 'film', section: 'screen' },
    { shelf_id: 'b', library_id: 'books', section: 'book' },
    { shelf_id: 'c', library_id: 'film', section: 'screen', deleted_at: 'yesterday' },
  ];
  const film = { item_id: 1, library_id: 'film', type: 'screen', lists: ['a'], list_positions: { a: 2 } };
  const shared = { item_id: 2, library_id: 'other', type: 'screen', lists: ['a'], list_positions: { a: 1 } };
  const novel = { item_id: 3, library_id: 'books', type: 'book', lists: ['b'] };
  const removed = { ...film, item_id: 4, deleted_at: 'yesterday' };
  const pending = { ...film, item_id: 5, optimistic: true };
  const media = [film, shared, novel, removed, pending];
  let reads = 0;
  const section = item => { reads++; return item.type; };
  const select = createTvLibraryIndex(media, shelves, false, section);
  const films = select(screen);
  assert.deepEqual(films.shelves, [shelves[0]]);
  assert.deepEqual(films.allItems, [film, shared, novel]);
  assert.deepEqual(films.libraryItems, [film, shared]);
  assert.deepEqual(films.shelfPages.get('a'), [[[shared, film], []]]);
  const books = select(book);
  assert.deepEqual(books.libraryItems, [novel]);
  const before = reads;
  assert.equal(select({ ...screen }), films);
  assert.equal(select({ ...book }), books);
  assert.equal(reads, before);
  assert.deepEqual(select({ ...book, type: 'game' }).libraryItems, []);
  assert.equal(select(screen), films);
  assert.equal(select(book), books);
  assert.deepEqual(select({ ...book, type: 'game' }).libraryItems, []);
  select({ id: 'custom', type: 'other' });
  assert.notEqual(select(screen), films);
  assert.deepEqual(select(null).libraryItems, [film, shared]);

  const next = createTvLibraryIndex([novel], shelves, false, section);
  assert.deepEqual(next(screen).libraryItems, []);
  const club = createTvLibraryIndex(media, shelves, true, section)(screen);
  assert.deepEqual(club.shelves, shelves.slice(0, 2));
  assert.deepEqual(club.libraryItems, [film, shared, novel]);
  assert.deepEqual(createTvLibraryIndex(null, null, false, section)(null).shelves, []);
});

function mockTvPreloader(t) {
  const images = [];
  const connection = { saveData: true };
  const baseURI = 'https://example.test/tv/';
  const tasks = [];
  let callback;
  const browser = {
    MessageChannel: class {
      port1 = { close() {} };
      port2 = { postMessage: () => tasks.push(this.port1.onmessage), close() {} };
    },
    requestAnimationFrame(fn) { callback = fn; return 1; },
    cancelAnimationFrame() { callback = undefined; },
    window: { navigator: { connection } },
    document: Object.assign(new EventTarget(), { hidden: false, baseURI }),
    location: new URL(baseURI),
    Image: class {
      constructor() { images.push(this); }
      removeAttribute(name) { delete this[name]; }
    },
  };
  for (const [name, value] of Object.entries(browser)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
    Object.defineProperty(globalThis, name, { configurable: true, value });
  }
  return { images, connection, baseURI, frame: () => callback(), resume: () => tasks.shift()() };
}

test('TV library preload walks outward lazily, then finishes deep pages in the original order', () => {
  const shelves = ['a', 'b', 'c', 'd', 'e'].map((shelf_id) => ({ shelf_id }));
  const sets = new Map([
    ['a', ['a0', 'a1']], ['b', ['b0']], ['c', ['c0', 'c1', 'c2', 'c3']], ['d', []], ['e', ['e0', 'e1']],
  ]);
  const remembered = { a: { page: 9 }, c: { page: 1 }, e: { page: -1 } };
  const pages = libraryPosterPages(shelves, sets, 2, 1, remembered);
  // Like the downloader, compare each non-empty set only on first visit.
  assert.deepEqual([...new Set([...pages].filter(Boolean))],
    ['c1', 'c2', 'c0', 'b0', 'a1', 'e0', 'c3', 'a0', 'e1']);
  assert.deepEqual([...libraryPosterPages([], new Map(), 0, 0)], []);
  assert.deepEqual([...new Set([...libraryPosterPages(shelves, sets, 4, 0)].filter(Boolean))],
    ['e0', 'e1', 'c0', 'b0', 'a0', 'c1', 'c2', 'c3', 'a1']);
});

test('TV shelf travel prioritises the remembered destination, direction, then reversal without wrapping', () => {
  const shelves = ['a', 'b', 'c', 'd', 'e'].map((shelf_id) => ({ shelf_id }));
  const sets = new Map(shelves.map(({ shelf_id: id }) => [id, [id + '0', id + '1']]));
  const saved = { c: { page: 1 }, d: { page: 8 } };
  assert.deepEqual(railPosterPages(shelves, sets, 2, 1, saved), ['c1', 'd1', 'e0', 'b0']);
  assert.deepEqual(railPosterPages(shelves, sets, 2, -1, saved), ['c1', 'b0', 'a0', 'd1']);
  assert.deepEqual(railPosterPages(shelves, sets, 0, -1), ['a0', undefined, undefined, 'b0']);
  sets.set('e', []);
  assert.deepEqual(railPosterPages(shelves, sets, 4, 1, saved), [undefined, undefined, undefined, 'd1']);
});

test('TV rail changes share the lazy preload queue and never skip a partially prioritised set', (t) => {
  const { images, connection, baseURI } = mockTvPreloader(t);
  const shelves = Array.from({ length: 12 }, (_, shelf_id) => ({ shelf_id }));
  const sets = new Map(shelves.map(({ shelf_id: id }) => [id, [
    [Array.from({ length: 10 }, (_, i) => ({ poster_url: id + '-' + i }))],
  ]]));
  const reads = [];
  const source = { get(id) { reads.push(id); return sets.get(id); } };
  let preferred;
  connection.saveData = false;
  const cancel = preloadShelfPosters(libraryPosterPages(shelves, source, 0, 0), (url) => url, () => preferred);
  assert.deepEqual(reads, [0]);
  assert.equal(images.length, 8);
  preferred = railPosterPages(shelves, sets, 8, 1);
  images[0].onload();
  assert.equal(images[8].src, baseURI + '8-0');
  preferred = railPosterPages(shelves, sets, 7, -1);
  images[1].onload();
  assert.equal(images[9].src, baseURI + '7-0');
  for (let i = 2; i < images.length; i++) images[i].onload();
  assert.equal(images.length, 120);
  assert.equal(new Set(images.map((image) => image.src)).size, 120);
  cancel();
});

test('TV poster preload resolves URLs as slots open, respects visibility and cancels pending work', (t) => {
  const { images, connection, baseURI } = mockTvPreloader(t);
  const first = [Array.from({ length: 8 }, (_, i) => ({ poster_url: i + '.jpg' }))];
  const second = [[
    { poster_url: '0.jpg' }, { poster_url: 'https://other.test/private.jpg' },
    { poster_url: 'https://[' }, { poster_url: 'http://image.tmdb.org/insecure.jpg' },
    { poster_url: 'https://image.tmdb.org/9.jpg' }, { poster_url: '10.jpg' },
  ]];
  let resolved = 0;
  const start = () => preloadShelfPosters([first, first, undefined, second], (url) => {
    resolved++;
    return url;
  });
  assert.equal(start(), undefined);
  assert.equal(resolved, 0);
  connection.saveData = false;
  const cancel = start();
  assert.equal(resolved, 8);
  assert.deepEqual(images.map((image) => image.src), first[0].map((item) => baseURI + item.poster_url));
  assert(images.every((image) => image.fetchPriority === 'low'));
  document.hidden = true;
  images[0].onload();
  assert.equal(resolved, 8);
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(resolved, 13);
  assert.equal(images[8].src, 'https://image.tmdb.org/9.jpg');
  images[1].onerror();
  assert.equal(images[9].src, baseURI + '10.jpg');
  cancel();
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(images.length, 10);
  assert(images.slice(2).every((image) => !image.src && !image.onload && !image.onerror));
});

test('TV preload releases abandoned images and late callbacks cannot start a new priority pass', (t) => {
  const { images, connection, baseURI } = mockTvPreloader(t);
  connection.saveData = false;
  const page = [Array.from({ length: 16 }, (_, i) => ({ poster_url: String(i) }))];
  let preferred;
  const cancel = preloadShelfPosters([page], (url) => url, () => preferred);
  const lateLoad = images[0].onload;
  const lateError = images[1].onerror;
  images[2].onload();
  assert.equal(images[2].src, baseURI + '2');
  assert.equal(images[2].onload, null);
  assert.equal(images[2].onerror, null);
  assert.equal(images.length, 9);
  cancel();
  preferred = [[[{ poster_url: 'another-library' }]]];
  lateLoad();
  lateError();
  document.dispatchEvent(new Event('visibilitychange'));
  cancel();
  assert.equal(images.length, 9);
  for (const [index, image] of images.entries()) {
    assert.equal(image.src, index === 2 ? baseURI + '2' : '');
    assert.equal(image.onload, null);
    assert.equal(image.onerror, null);
  }
});

test('TV warm returns recheck nearby sets and retry missing, failed, changed and expired artwork', (t) => {
  const { images, connection, baseURI, frame } = mockTvPreloader(t);
  const items = Array.from({ length: 26 }, (_, i) => ({ poster_url: i + '.jpg' }));
  const pages = items.map(item => [[item]]);
  const warmed = new Map();
  const start = () => preloadShelfPosters(pages, url => url, undefined, warmed);
  const finish = (img) => img.onload({ type: 'load' });
  connection.saveData = false;
  const stop = start();
  for (let i = 0; i < 17; i++) {
    if (i === 12) images[i].onerror({ type: 'error' });
    else finish(images[i]);
  }
  assert.equal(images.length, 25);
  stop();
  images.length = 0;
  items[10].poster_url = 'changed.jpg';
  warmed.set(baseURI + items[11].poster_url, performance.now() - 61_000);
  const cancel = start();
  assert.deepEqual(images.map(img => img.src), items.slice(0, 8).map(item => baseURI + item.poster_url));
  for (const img of images) Object.assign(img, { complete: true, naturalWidth: 342 });
  frame();
  frame();
  for (const img of images) finish(img);
  // Successful, unchanged items outside the sample are the only omissions.
  assert.deepEqual(images.slice(8).map(img => img.src),
    [10, 11, 12, 17, 18, 19, 20, 21, 22, 23, 24, 25].map(i => baseURI + items[i].poster_url));
  cancel();

  images.length = 0;
  const cold = start();
  for (const img of images) Object.assign(img, { complete: true, naturalWidth: 342 });
  images[3].naturalWidth = 0;
  frame();
  frame();
  for (const img of images) finish(img);
  assert.deepEqual(images.map(img => img.src), items.map(item => baseURI + item.poster_url));
  cold();
  images.length = 0;
  const retry = start();
  images[0].onerror({ type: 'error' });
  retry();
  assert(!warmed.has(baseURI + '0.jpg'));
  assert(!warmed.has(baseURI + '1.jpg'));
  assert(warmed.has(baseURI + '9.jpg'));
  images.length = 0;
  connection.saveData = true;
  assert.equal(start(), undefined);
  assert.equal(images.length, 0);
});

test('TV preload yields on sparse pages, accepts new priority and cannot restart after cancellation', async (t) => {
  const { connection, images, baseURI, resume } = mockTvPreloader(t);
  connection.saveData = false;
  const blocked = Array.from({ length: 300 }, (_, i) => ({ poster_url: 'https://other.test/' + i }));
  const first = [[...blocked, { poster_url: 'tail' }]];
  const last = [[{ poster_url: 'priority' }]];
  let reads = 0;
  let preferred;
  const start = () => preloadShelfPosters([first, last], (url) => {
    reads++;
    return url;
  }, () => preferred);
  const stop = start();
  const partial = reads;
  assert(partial > 0 && partial < blocked.length);
  stop();
  await resume();
  assert.equal(reads, partial);
  assert.equal(images.length, 0);

  const cancel = start();
  document.hidden = true;
  await resume();
  assert.equal(images.length, 0);
  preferred = [last];
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  for (let i = 0; i < 50 && images.length < 2; i++) await resume();
  assert.deepEqual(images.map(img => img.src), [baseURI + 'priority', baseURI + 'tail']);
  cancel();
});

test('TV preload bounds successful URL hints while completing a larger library', (t) => {
  const { connection, images, baseURI } = mockTvPreloader(t);
  connection.saveData = false;
  const warmed = new Map();
  const row = Array.from({ length: 2400 }, (_, i) => ({ poster_url: String(i) }));
  const cancel = preloadShelfPosters([[row]], url => url, undefined, warmed);
  for (const image of images) image.onload({ type: 'load' });
  assert.equal(images.length, row.length);
  assert.equal(warmed.size, 2048);
  assert(!warmed.has(baseURI + '0'));
  assert(warmed.has(baseURI + '2399'));
  cancel();
});

test('TV poster priority can change mid-page without skipping or duplicating downloads', (t) => {
  const { images, connection, baseURI } = mockTvPreloader(t);
  connection.saveData = false;
  const pages = ['a', 'b', 'c', 'd'].map((name) =>
    [Array.from({ length: 10 }, (_, i) => ({ poster_url: name + i }))]);
  pages[2][0].unshift({ poster_url: 'https://other.test/private.jpg' }, { poster_url: 'a0' });
  let preferred;
  const cancel = preloadShelfPosters(pages, (url) => url, () => preferred);
  assert.equal(images.length, 8);
  preferred = [pages[2]];
  images[0].onload();
  assert.equal(images[8].src, baseURI + 'c0');
  preferred = [pages[3]];
  images[1].onload();
  assert.equal(images[9].src, baseURI + 'd0');
  preferred = undefined;
  images[2].onload();
  assert.equal(images[10].src, baseURI + 'a8');
  for (let i = 3; i < 40; i++) images[i].onload();
  assert.equal(images.length, 40);
  assert.equal(new Set(images.map((image) => image.src)).size, 40);
  assert(images.every((image) => image.src.startsWith(baseURI) && image.fetchPriority === 'low'));
  cancel();
});

test('TV shelf focus turns pages in the same row and works with incomplete sets', () => {
  const pages = pairedShelfSegments(Array.from({ length: 36 }, (_, index) => ({ item_id: index + 1 })));
  assert.deepEqual(moveShelfItem(pages, 0, 'item:7', 'Right'), { page: 1, focus: 'item:15' });
  assert.deepEqual(moveShelfItem(pages, 0, 'item:14', 'Right'), { page: 1, focus: 'item:22' });
  assert.deepEqual(moveShelfItem(pages, 1, 'item:22', 'Left'), { page: 0, focus: 'item:14' });
  assert.deepEqual(moveShelfItem(pages, 2, 'item:35', 'Down'), { page: 2, focus: 'item:36' });
  assert.deepEqual(moveShelfItem(pages, 2, 'item:36', 'Down'), { page: 2, focus: 'sets' });
  assert.deepEqual(moveShelfItem(pages, 0, 'item:7', 'Up'), { page: 0, focus: 'pick' });
  assert.deepEqual(moveShelfItem(pages, 0, 'item:1', 'Left'), { page: 0, edge: 'Left' });
  assert.deepEqual(moveShelfItem(pages, 2, 'item:36', 'Right'), { page: 2, edge: 'Right' });
  const lastPageWithOneRow = pairedShelfSegments(Array.from({ length: 20 }, (_, index) => ({ item_id: index + 1 })));
  assert.deepEqual(moveShelfItem(lastPageWithOneRow, 0, 'item:14', 'Right'), { page: 1, focus: 'item:15' });
  assert.equal(moveShelfItem([], 0, 'item:1', 'Down'), null);
});

test('TV spatial navigation prefers controls in the requested row or column', () => {
  const point = (element, x, y) => ({ element, x, y, width: 30, height: 24 });
  const origin = point('origin', 0, 0);
  const controls = [point('aligned right', 90, 0), point('diagonal', 35, 35), point('aligned below', 0, 75)];
  assert.equal(directionalTarget(origin, controls, 'Right'), 'aligned right');
  assert.equal(directionalTarget(origin, controls, 'Down'), 'aligned below');
  assert.equal(directionalTarget(origin, controls, 'Left'), undefined);
});

test('TV has its own static page and keeps standard management controls out of its drawer', async () => {
  const [config, entry, app] = await Promise.all([read('vite.config.js'), read('tv/index.html'), read('src/App.jsx')]);
  assert.match(config, /input: \['index\.html', 'tv\/index\.html'\]/);
  assert.match(entry, /<body data-edition="tv">/);
  assert.match(app, /canEdit=\{!tv && canEditSelectedMedia\}/);
  assert.match(app, /canRate=\{!tv && canEditCollection\}/);
  assert.match(app, /!tv && !wrappedSnapshot && <button type="button" aria-label="Shelves"/);
  assert.match(app, /canSetOwned=\{tv \?/);
});

test('TV library Pick uses the active library pool without loading the rest of the collection', async () => {
  const tv = await read('src/tv/TvRoom.jsx');
  const pick = tv.slice(tv.indexOf('async function libraryPick()'), tv.indexOf('function renderPoster('));
  assert.match(tv, /onClick=\{libraryPick\}>[\s\S]*?'Pick from library'/);
  assert.match(pick, /new Map\(libraryItems\.map/);
  assert.doesNotMatch(pick, /onPrepareCollection/);
});

test('TV poster details use the standard presentation and only the poster opens the drawer', async () => {
  const [app, tv, styles] = await Promise.all([read('src/App.jsx'), read('src/tv/TvRoom.jsx'), read('src/public.css')]);
  assert.match(tv, /onOpen \? <button className="tv-poster-open"[\s\S]*?<\/button>[\s\S]*?: <div className="tv-poster-open">\{face\}<\/div>\}[\s\S]*?<CardDetails[^>]*readOnly \/>/);
  assert.match(app, /const Metadata = readOnly \? 'div' : 'button'/);
  assert.match(app, /editable=\{!readOnly && canRate\}/);
  assert.match(app, /if \(readOnly\) return <span className=\{cls\(className, 'is-read-only'\)\} role="img"/);
  assert.match(styles, /\.tv-room::before,\s*\.shelf-collaboration-invite-dialog/);
  assert.match(tv, /className="tv-quiet tv-shelf-pick"/);
});

test('TV shows lower shelves in spare space and keeps directional focus on the active shelf', async () => {
  const [tv, styles] = await Promise.all([read('src/tv/TvRoom.jsx'), read('src/tv/tv.css')]);
  assert.match(tv, /new ResizeObserver\(measure\)/);
  assert.match(tv, /renderShelfRows\(shelf, rows, activePage, true\)/);
  assert.match(tv, /if \(loading \|\| index < 0 \|\| usesTwoRows\(shelfPages\.get\(shelfId\)\)\) return EMPTY_ITEMS/);
  assert.match(tv, /renderShelfRows\(preview, pages\[page\], page, false\)/);
  assert.match(styles, /\.tv-lower-shelves \{[^}]*overflow: clip/);
});

test('shelf indexing performs one membership pass while preserving positions and source order', () => {
  const source = [
    { item_id: 'one', lists: ['a', 'b'], list_positions: { a: 2 } },
    { item_id: 'two', lists: ['a'], list_positions: { a: 1 } },
    { item_id: 'three', lists: ['a', 'b'], list_positions: {} },
  ];
  const indexed = indexShelfItems(source, source);
  assert.deepEqual(indexed.get('a').map((item) => item.item_id), ['two', 'one', 'three']);
  assert.deepEqual(indexed.get('b').map((item) => item.item_id), ['one', 'three']);
  assert.deepEqual(
    sortShelfItems([source[2], source[0]], 'b', source).map((item) => item.item_id),
    ['one', 'three'],
  );
});

test('poster proximity loading shares one observer, cleans it up, and respects reduced-data signals', () => {
  const observed = [];
  const unobserved = [];
  let disconnected = 0;
  let observerCallback;
  const manager = createPosterObserverManager((callback, options) => {
    observerCallback = callback;
    assert.deepEqual(options, { rootMargin: POSTER_PREFETCH_MARGIN });
    return {
      observe: (element) => observed.push(element),
      unobserve: (element) => unobserved.push(element),
      disconnect: () => { disconnected += 1; },
    };
  }, POSTER_PREFETCH_MARGIN);
  const first = {};
  const second = {};
  let loaded = 0;
  manager.observe(first, () => { loaded += 1; });
  const stopSecond = manager.observe(second, () => { loaded += 1; });
  assert.deepEqual(observed, [first, second]);
  assert.equal(manager.pendingCount(), 2);

  observerCallback([{ target: first, isIntersecting: true }, { target: second, isIntersecting: false }]);
  assert.equal(loaded, 1);
  assert.equal(manager.pendingCount(), 1);
  stopSecond();
  assert.equal(manager.pendingCount(), 0);
  assert.deepEqual(unobserved, [first, second]);
  assert.equal(disconnected, 1);

  assert.equal(posterPrefetchMargin({
    navigator: { connection: { saveData: false, effectiveType: '4g' } },
    matchMedia: () => ({ matches: false }),
  }), POSTER_PREFETCH_MARGIN);
  assert.equal(posterPrefetchMargin({
    navigator: { connection: { saveData: true } },
    matchMedia: () => ({ matches: false }),
  }), REDUCED_DATA_POSTER_PREFETCH_MARGIN);
});

test('desktop shelves mount only the current and adjacent segments while mobile keeps continuous scrolling', async () => {
  const [app, layout] = await Promise.all([
    read('src/App.jsx'),
    read('src/media-layout.css'),
  ]);
  assert.match(app, /const renderSegment = mobileShelfPaging \|\| Math\.abs\(segmentIndex - currentSegment\) <= 1/);
  assert.match(app, /aria-hidden=\{!renderSegment \|\| undefined\}/);
  assert.match(layout, /\.poster-segment\.is-deferred \{\s*visibility: hidden;/);
});

test('loading skeletons use the same seven-card desktop geometry and poster ratio as shelves', async () => {
  const [app, layout, publicStyles] = await Promise.all([
    read('src/App.jsx'),
    read('src/media-layout.css'),
    read('src/public.css'),
  ]);
  assert.match(app, /\[0, 1, 2, 3, 4, 5, 6\]\.map/);
  assert.match(layout, /\.section-loading-posters \{[^}]*repeat\(7, minmax\(var\(--shelf-card-min\), 1fr\)\)/);
  assert.match(layout, /\.section-loading-posters \{[^}]*min-width: var\(--shelf-segment-min\)/);
  assert.match(layout, /\.section-loading-posters \.skeleton-poster \{[^}]*aspect-ratio: 2 \/ 2\.96/);
  assert.match(publicStyles, /\.skeleton-card-grid\{[^}]*repeat\(7,minmax\(0,1fr\)\)/);
  assert.match(publicStyles, /\.skeleton-poster\{[^}]*aspect-ratio:2\/2\.96/);
  assert.match(publicStyles, /\.skeleton-card-grid\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(publicStyles, /\.skeleton-card-grid article:nth-child\(n\+4\)\{display:none\}/);
});

test('shelf removal uses the same muted control styling as the edit icon', async () => {
  const app = await read('src/App.jsx');
  const publicStyles = await read('src/public.css');
  const layoutStyles = await read('src/media-layout.css');
  assert.match(app, /className="delete-shelf" aria-label=\{`Move \$\{shelf\.name\} to Bin`\}[\s\S]*?<Trash2 size=\{15\} \/>/);
  assert.doesNotMatch(app, /className="delete-shelf"[\s\S]{0,180}<X size=\{15\}/);
  assert.doesNotMatch(publicStyles, /\.delete-shelf\{[^}]*opacity:/);
  assert.doesNotMatch(layoutStyles, /\.shelf-head \.delete-shelf\s*\{[^}]*color:/);
});

test('the Media Room ships an installable standalone web app shell without caching shared data', async () => {
  const html = await read('index.html');
  const main = await read('src/main.jsx');
  const worker = await read('public/sw.js');
  const manifest = JSON.parse(await read('public/manifest.webmanifest'));
  const icon192 = await readFile(new URL('../public/icons/media-room-192.png', import.meta.url));
  const icon512 = await readFile(new URL('../public/icons/media-room-512.png', import.meta.url));
  const maskable512 = await readFile(new URL('../public/icons/media-room-maskable-512.png', import.meta.url));

  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.ok(manifest.icons.some((icon) => icon.sizes === '192x192'));
  assert.ok(manifest.icons.some((icon) => icon.sizes === '512x512' && icon.purpose === 'any'));
  assert.ok(manifest.icons.some((icon) => icon.sizes === '512x512' && icon.purpose === 'maskable'));
  assert.ok(icon192.length > 1000 && icon512.length > 1000 && maskable512.length > 1000);
  assert.match(html, /rel="manifest" href="%BASE_URL%manifest\.webmanifest"/);
  assert.match(html, /rel="apple-touch-icon"/);
  assert.match(html, /apple-mobile-web-app-capable/);
  assert.match(main, /navigator\.serviceWorker\.register\(workerUrl, \{ scope \}\)/);
  assert.match(worker, /request\.method !== 'GET' \|\| url\.origin !== self\.location\.origin/);
  assert.match(worker, /if \(url\.href === APP_ROOT\)/);
  assert.doesNotMatch(worker, /supabase|collection_share|media_reactions/);
});

const shelfItems = (count, title = (index) => `Item ${index + 1}`) => Array.from({ length: count }, (_, index) => ({ database_id: `media-${index + 1}`, title: title(index) }));

test('watchlist request copy uses the specified user-facing language without progress summaries', async () => {
  assert.equal(watchlistRequestMessage({
    request_type: 'priority_stamp_removal',
    requester_name: 'Alex',
    media_title: 'Arrival',
  }), 'Alex has asked you to remove your priority stamp from Arrival.');
  assert.equal(watchlistRequestMessage({
    request_type: 'move_watched_item',
    requester_name: 'Kit',
    media_title: 'Past Lives',
  }), 'Kit has marked Past Lives as watched and asked you to move it out of your watchlist.');
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  assert.doesNotMatch(app, /stampRequestProgress|watchlist-request-progress/);
  assert.doesNotMatch(styles, /watchlist-request-progress/);
  assert.doesNotMatch(app, /\d+\s+cleared|awaiting response/i);
});

test('persistent watchlist requests are server-authoritative and ownership safe', async () => {
  const migration = await read('supabase/migrations/20260726010000_watchlist_requests.sql');
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  assert.match(migration, /create table public\.watchlist_requests/);
  assert.match(migration, /status text not null default 'pending' check \(status in \('pending', 'accepted', 'declined'\)\)/);
  assert.match(migration, /state text not null default 'active'[\s\S]*'removal_requested'/);
  assert.match(migration, /create policy "Request participants can read watchlist requests"/);
  assert.match(migration, /target_user_id = auth\.uid\(\) and status = 'pending'/);
  assert.match(migration, /not s\.show_in_main_watchlist/);
  assert.match(migration, /insert into public\.shelf_media_items[\s\S]*delete from public\.shelf_media_items/);
  assert.match(migration, /response = 'not_now'[\s\S]*return jsonb_build_object\('status', 'pending'\)/);
  assert.match(migration, /state = 'active'[\s\S]*final_response = 'keep_stamp'/);
  assert.doesNotMatch(migration, /grant (insert|update|delete) on public\.watchlist_requests to authenticated/);
  assert.match(app, /Request priority stamp removal/);
  assert.match(app, /Move to another shelf/);
  assert.match(app, /Not now/);
  assert.match(app, /Keep in watchlist/);
  assert.match(app, /SIGNED IN · WATCHLIST/);
  assert.match(app, /account-request-badge/);
  const usersDialog = app.slice(app.indexOf('function UsersDialog'), app.indexOf('function ClubHubCard'));
  const accountDialog = app.slice(app.indexOf('function AccountDialog'), app.indexOf('function mediaForm'));
  const accountRequestUi = app.slice(app.indexOf('function AccountWatchlistRequestRow'), app.indexOf('function mediaForm'));
  assert.doesNotMatch(usersDialog, /watchlistRequests|WATCHLIST REQUESTS|account-watchlist-requests/);
  assert.match(accountDialog, /<AccountWatchlistRequests requests=\{watchlistRequests\}/);
  assert.match(accountRequestUi, /account-watchlist-requests/);
  assert.match(accountRequestUi, /className="account-watchlist-dotted-strip" aria-hidden="true"/);
  assert.match(accountRequestUi, /className="account-watchlist-summary"/);
  assert.match(accountRequestUi, /account-watchlist-dotted-strip[\s\S]*account-watchlist-summary[\s\S]*requests\.map/);
  assert.match(accountRequestUi, /requests\.map/);
  assert.match(app, /function AccountWatchlistRequestRow/);
  assert.match(app, /function AccountWatchlistRequests/);
  assert.match(app, /openingRequestRef\.current = request\.id/);
  assert.match(app, /const opened = await openPendingWatchlistRequest\(request\);[\s\S]*if \(opened\) setAccountOpen\(false\)/);
  assert.match(app, /const openVersion = \+\+pendingRequestOpenVersion\.current/);
  assert.match(app, /watchlist_requests: \(current\.watchlist_requests \|\| \[\]\)\.filter\(\(request\) => request\.id !== pendingWatchlistRequest\.id\)/);
  assert.match(app, /className="watchlist-request-dotted-strip" aria-hidden="true"/);
  assert.match(app, /className="watchlist-request-body"/);
  assert.match(app, /className="watchlist-keep-tertiary"[\s\S]*className="watchlist-not-now"[\s\S]*className="watchlist-move-primary" icon=\{ListOrdered\}/);
  assert.match(styles, /\.signed-in-account\{position:relative;overflow:visible!important\}/);
  assert.match(styles, /\.account-dialog-body\{[^}]*overflow-y:auto;[^}]*env\(safe-area-inset-bottom\)/);
  assert.match(styles, /\.account-watchlist-requests\{[^}]*overflow:visible/);
  assert.match(styles, /\.account-watchlist-dotted-strip\{[^}]*min-height:22px[^}]*radial-gradient/);
  assert.match(styles, /\.account-watchlist-summary\{[^}]*background:#f8efe5[^}]*grid-template-columns:auto minmax\(0,1fr\) auto/);
  assert.match(styles, /\.account-request-copy strong\{[^}]*overflow-wrap:anywhere/);
  assert.match(styles, /\.watchlist-request-dialog\{[^}]*grid-template-rows:36px auto minmax\(0,1fr\)/);
  assert.match(styles, /\.watchlist-request-dotted-strip\{min-height:36px/);
  assert.match(styles, /\.watchlist-request-body\{[^}]*overflow-y:auto/);
  assert.match(styles, /\.watchlist-move-primary\{[^}]*background:#6f302d!important/);
  assert.match(styles, /@media\(max-width:620px\)[\s\S]*\.move-actions \.watchlist-move-primary\{order:1\}[\s\S]*\.move-actions \.watchlist-keep-tertiary\{order:3/);
});

test('obsolete watchlist requests resolve after independent completion and Not now stays pending', async () => {
  const requestMigration = await read('supabase/migrations/20260726010000_watchlist_requests.sql');
  const cleanupMigration = await read('supabase/migrations/20260813010000_collaborative_shelves_and_request_cleanup.sql');
  const app = await read('src/App.jsx');
  assert.match(cleanupMigration, /before update of deleted_at or delete on public\.media_items/);
  assert.match(cleanupMigration, /old\.deleted_at is null and new\.deleted_at is not null[\s\S]*request_type='move_watched_item'[\s\S]*status='pending'/);
  assert.match(cleanupMigration, /tg_op = 'DELETE'[\s\S]*delete from public\.watchlist_requests[\s\S]*request_type='move_watched_item'/);
  assert.match(requestMigration, /response = 'not_now'[\s\S]*return jsonb_build_object\('status', 'pending'\)/);
  assert.match(app, /isStampRequest[\s\S]*className="watchlist-not-now"[\s\S]*onClick=\{onDismiss\}>Not now/);
  assert.match(requestMigration, /reaction_enabled[\s\S]*else[\s\S]*delete from public\.media_reactions[\s\S]*final_response = 'clear_stamp'[\s\S]*status = 'pending'/);
  assert.match(requestMigration, /list_watchlist_requests[\s\S]*wr\.target_user_id = auth\.uid\(\) and wr\.status = 'pending'/);
});

test('collaborative shelves are invitation, social eligibility, provenance, and RLS enforced', async () => {
  const migration = await read('supabase/migrations/20260813010000_collaborative_shelves_and_request_cleanup.sql');
  const app = await read('src/App.jsx');
  const writes = await read('src/media-write.js');
  const social = await read('src/social.js');
  const data = await read('src/supabase-data.js');
  const styles = await read('src/public.css');

  assert.match(migration, /create table public\.shelf_collaborations/);
  assert.match(migration, /unique \(shelf_id, collaborator_id\)/);
  assert.match(migration, /create or replace function public\.collaboration_socially_eligible[\s\S]*public\.friendships[\s\S]*public\.club_memberships/);
  assert.match(migration, /create or replace function public\.set_shelf_collaborator[\s\S]*Shelf owner access required/);
  assert.match(migration, /collaboration_enabled[\s\S]*active=true[\s\S]*popup_acknowledged_at=null/);
  assert.match(migration, /collaboration_enabled[\s\S]*active=false[\s\S]*revocation_reason='owner_revoked'/);
  assert.match(migration, /revoke_collaboration_after_unfriend[\s\S]*revoke_collaboration_after_club_change/);
  assert.match(migration, /revocation_reason='social_access_lost'/);
  const socialRevocation = migration.slice(migration.indexOf('create or replace function public.revoke_ineligible_shelf_collaborations'), migration.indexOf('drop trigger if exists revoke_collaboration_after_unfriend'));
  assert.doesNotMatch(socialRevocation, /active=true/);

  assert.match(migration, /add column if not exists contributor_id[\s\S]*contributed_to_shelf_id/);
  assert.match(migration, /create or replace function public\.create_collaborative_shelf_item/);
  assert.match(migration, /Active shelf collaboration required/);
  assert.match(migration, /insert into public\.media_items[\s\S]*auth\.uid\(\),target_shelf_id[\s\S]*insert into public\.shelf_media_items/);
  assert.match(migration, /Active collaborators can update their contributed media/);
  assert.match(migration, /Active collaborators can delete their contributed media/);
  assert.match(migration, /contributor_id=auth\.uid\(\)[\s\S]*shelf_collaboration_is_active/);
  assert.match(migration, /Collaborative item provenance cannot be changed/);
  assert.match(migration, /if public\.can_manage_collection\(old\.collection_id\) then[\s\S]*return (old|new)/);
  assert.doesNotMatch(migration, /Active collaborators can (update|delete)[\s\S]*public\.can_manage_collection/);

  assert.match(social, /rpc\(token, 'set_shelf_collaborator'/);
  assert.match(social, /rpc\(token, 'acknowledge_shelf_collaboration'/);
  assert.match(writes, /rpc\/create_collaborative_shelf_item/);
  assert.match(data, /canCollaborate: Boolean\(shelf\.can_collaborate\)/);
  assert.match(data, /contributorId: item\.contributor_id/);
  assert.match(app, />Invite to collaborate</);
  assert.match(app, /user\.friend \|\| user\.shared_clubs\?\.length/);
  assert.match(app, /canAdd=\{\(canEdit \|\| shelf\.canCollaborate\)/);
  assert.match(app, /canEditSelectedMedia[\s\S]*selectedMedia\?\.contributorId === account\?\.profile\?\.id[\s\S]*selectedMedia\?\.lists\?\.includes\(selectedMedia\.contributedShelfId\)[\s\S]*selectedContributionShelf\?\.canCollaborate/);
  assert.match(app, /canManageShelves=\{canEditCollection && !selectedMedia\.deleted_at\}/);
  assert.match(app, /item\.contributor[\s\S]*personDisplayName\(item\.contributor\)[\s\S]*added/);
  assert.match(styles, /\.shelf-collaboration-dotted-strip/);
  assert.match(styles, /\.drawer-contributor/);
});

test('collaboration invitations have one-time login acknowledgement, persistent history, and direct shelf navigation', async () => {
  const migration = await read('supabase/migrations/20260813010000_collaborative_shelves_and_request_cleanup.sql');
  const app = await read('src/App.jsx');
  assert.match(migration, /'shelf_collaboration_notifications'/);
  assert.match(migration, /popup_acknowledged_at/);
  assert.match(migration, /'notification_count'[\s\S]*collaboration\.popup_acknowledged_at is null/);
  assert.match(migration, /create or replace function public\.acknowledge_shelf_collaboration/);
  assert.match(app, /notifications\.find\(\(notification\) => !notification\.popup_acknowledged_at\)/);
  assert.match(app, /function ShelfCollaborationInviteDialog/);
  assert.match(app, /function AccountShelfCollaborations/);
  assert.match(app, /<AccountShelfCollaborations notifications=\{collaborationNotifications\}/);
  assert.match(app, /Open Shelf/);
  assert.match(app, /media-room:view-copied-shelf[\s\S]*collection_id: notification\.collection_id[\s\S]*shelf_id: notification\.shelf_id/);
});

test('collaborators always receive Add Item and friends appear in member-view navigation', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /collaborativeShelfIds = new Set\(\(userHub\?\.shelf_collaboration_notifications \|\| \[\]\)\.map\(\(notification\) => notification\.shelf_id\)\)/);
  assert.match(app, /canCollaborate: Boolean\(shelf\.canCollaborate \|\| collaborativeShelfIds\.has\(shelf\.shelf_id\)\)/);
  assert.match(app, /canAdd=\{\(canEdit \|\| shelf\.canCollaborate\) && !shelf\.virtual\}/);
  assert.match(app, /<Button className="shelf-control-button shelf-add-button" icon=\{Plus\} onClick=\{onAdd\}>Add Item<\/Button>/);
  assert.match(app, /selectedContributionShelf\?\.canCollaborate \|\| collaborativeShelfIds\.has\(selectedMedia\.contributedShelfId\)/);
  assert.match(app, /friendOwnerIds = \(userHub\?\.users \|\| \[\]\)\.filter\(\(user\) => user\.friend\)\.map\(\(user\) => user\.id\)/);
  assert.match(app, /memberViewOwnerIds = new Set\(\[\.\.\.adminMemberClubs\.flatMap\(\(club\) => club\.member_ids\), \.\.\.friendOwnerIds\]\)/);
});

test('active collaborators can enrich only media they contributed to their collaborative shelf', async () => {
  const app = await read('src/App.jsx');
  const poster = await read('supabase/functions/enrich-poster/index.ts');
  const details = await read('supabase/functions/enrich-details/index.ts');

  assert.match(app, /canReviewPoster=\{Boolean\(\(canEditSelectedMedia \|\| isAdmin\)/);
  for (const edge of [poster, details]) {
    const batchEnrichment = edge.slice(edge.indexOf('if (body.enrich_section)'), edge.indexOf('const { data: item'));
    assert.match(batchEnrichment, /collection\.owner_id !== user\.id && !isAdmin/);
    assert.doesNotMatch(batchEnrichment, /canEnrichMediaItem/);
    assert.match(edge, /async function canEnrichMediaItem/);
    assert.match(edge, /item\.contributor_id !== userId \|\| !item\.contributed_to_shelf_id/);
    assert.match(edge, /rpc\('shelf_collaboration_is_active'/);
    assert.match(edge, /rpc\('collaborative_media_membership_is_valid'/);
    assert.match(edge, /collaborationActive === true && membershipValid === true/);
    assert.match(edge, /select\('[^']*contributor_id,contributed_to_shelf_id,libraries!inner\(deleted_at\)'\)/);
    assert.match(edge, /if \(!await canEnrichMediaItem\(client, item, user\.id, isAdmin\)\)/);
  }
});

test('legacy shelf groups convert to the alternating canonical set order', () => {
  const items = shelfItems(30);
  assert.deepEqual(legacyVisualOrderToCanonical(items).map((item) => item.database_id), [
    ...shelfItems(7).map((item) => item.database_id),
    ...Array.from({ length: 7 }, (_, index) => `media-${index + 16}`),
    ...Array.from({ length: 7 }, (_, index) => `media-${index + 8}`),
    ...Array.from({ length: 7 }, (_, index) => `media-${index + 23}`),
    'media-15', 'media-30',
  ]);
  assert.deepEqual(legacyVisualOrderToCanonical(shelfItems(7)).map((item) => item.database_id), shelfItems(7).map((item) => item.database_id));
});

test('canonical shelf boundaries place 8, 15, 22 and later sets in paired rows', () => {
  const segments = pairedShelfSegments(shelfItems(43));
  assert.equal(segments[0][0][0].database_id, 'media-1');
  assert.equal(segments[0][1][0].database_id, 'media-8');
  assert.equal(segments[1][0][0].database_id, 'media-15');
  assert.equal(segments[1][1][0].database_id, 'media-22');
  assert.equal(segments[2][0][0].database_id, 'media-29');
  assert.equal(segments[2][1][0].database_id, 'media-36');
  assert.equal(segments[3][0][0].database_id, 'media-43');
});

test('shelf moves shift only intervening entries and keep every position filled', () => {
  const items = shelfItems(14);
  const initial = createShelfDraft(items);
  const moved = moveToPosition(initial, 'media-3', 5);
  assert.deepEqual(serializeShelfDraft(moved).slice(0, 7).map((item) => item.database_id),
    ['media-1', 'media-2', 'media-4', 'media-5', 'media-3', 'media-6', 'media-7']);
  assert.equal(serializeShelfDraft(initial)[2].database_id, 'media-3');
  assert.deepEqual(moveToPosition(moved, 'media-3', 3).items, items);
  assert.equal(moveToPosition(initial, 'media-3', 15), initial);
});

test('shelf reordering moves position seven to eight and works across multiple rows', () => {
  const initial = createShelfDraft(shelfItems(16));
  const moved = moveToPosition(initial, 'media-7', 8);
  const [first, second, third] = canonicalSets(serializeShelfDraft(moved));
  assert.equal(first.at(-1).database_id, 'media-8');
  assert.equal(second[0].database_id, 'media-7');
  assert.equal(third.length, 2);
  const movedAgain = moveToPosition(moved, 'media-7', 16);
  assert.equal(serializeShelfDraft(movedAgain).at(-1).database_id, 'media-7');
  assert.deepEqual(validateShelfDraft(movedAgain), []);
});

test('matching titles remain distinct while membership cloning or loss is rejected', () => {
  const duplicates = shelfItems(2, () => 'Killing Gunther');
  assert.deepEqual(validateShelfDraft(createShelfDraft(duplicates)), []);
  const corrupted = { ...createShelfDraft(duplicates), items: [duplicates[0], duplicates[0]] };
  assert.ok(validateShelfDraft(corrupted).some((error) => /membership unexpectedly/.test(error)));
});

test('shelf date ordering is stable for ties and appends undated entries in their current order', () => {
  const items = shelfItems(8);
  const dates = [null, '2026-02-10', '2025-02-10', null, '2026-02-10', '2026-11-10', '', '2026-02-30'];
  const initial = createShelfDraft(items.map((item, index) => ({ ...item, logged_on: dates[index] })));
  const ranks = (draft) => serializeShelfDraft(draft).map((item) => item.database_id);
  const recent = setShelfDraftDateOrder(initial, 'recent');
  const earliest = setShelfDraftDateOrder(initial, 'earliest');
  assert.deepEqual(ranks(recent), ['media-6', 'media-2', 'media-5', 'media-3', 'media-1', 'media-4', 'media-7', 'media-8']);
  assert.deepEqual(ranks(earliest), ['media-3', 'media-2', 'media-5', 'media-6', 'media-1', 'media-4', 'media-7', 'media-8']);
  assert.deepEqual(ranks(initial), items.map((item) => item.database_id));
  assert.equal(setShelfDraftDateOrder(recent, 'recent'), recent);
  assert.equal(recent.dateOrder, 'recent');
  assert.equal(earliest.dateOrder, 'earliest');
  assert.equal(moveToPosition(recent, 'media-6', 2), recent);
  assert.equal(sortShelfDraftByStars(recent, 'highest'), recent);
});

test('same-date arrangement retains the chronological mode and survives direction changes and reload', () => {
  const shelfId = '2026';
  const items = [
    { item_id: 'part-two', logged_on: '2026-12-18' },
    { item_id: 'dune', logged_on: '2026-12-18' },
    { item_id: 'earlier', logged_on: '2026-12-16' },
    { item_id: 'undated-a', logged_on: null },
    { item_id: 'undated-b', logged_on: null },
  ];
  const recent = createShelfDraft(items, 'recent');
  const arranged = moveToPosition(recent, 'dune', 1);
  const ids = (draft) => serializeShelfDraft(draft).map((item) => item.item_id);
  assert.equal(arranged.dateOrder, 'recent');
  assert.deepEqual(ids(arranged), ['dune', 'part-two', 'earlier', 'undated-a', 'undated-b']);
  assert.equal(moveToPosition(arranged, 'dune', 3), arranged);
  assert.equal(moveToPosition(arranged, 'earlier', 4), arranged);
  assert.deepEqual(ids(moveToPosition(arranged, 'undated-b', 4)).slice(-2), ['undated-b', 'undated-a']);

  const oldest = setShelfDraftDateOrder(arranged, 'earliest');
  assert.deepEqual(ids(oldest), ['earlier', 'dune', 'part-two', 'undated-a', 'undated-b']);
  assert.equal(moveToPosition(oldest, 'dune', 1), oldest);
  assert.equal(moveToPosition(oldest, 'part-two', 2).dateOrder, 'earliest');
  assert.deepEqual(ids(setShelfDraftDateOrder(oldest, 'recent')), ids(arranged));

  const manual = setShelfDraftDateOrder(arranged, 'manual');
  assert.equal(manual.items, arranged.items);
  assert.deepEqual(ids(moveToPosition(manual, 'earlier', 1)), ['earlier', 'dune', 'part-two', 'undated-a', 'undated-b']);

  const persisted = arranged.items.map((item, index) => ({
    ...item, lists: [shelfId], list_positions: { [shelfId]: (index + 1) * 1000 },
  }));
  const laterLog = { item_id: 'third-log', logged_on: '2026-12-18', lists: [shelfId], list_positions: { [shelfId]: 5001 } };
  const incoming = [laterLog, ...persisted.toReversed()];
  const readShelf = (dateOrder) => indexShelfItems(incoming, incoming, [{ shelf_id: shelfId, datedItems: true, dateOrder }])
    .get(shelfId).map((item) => item.item_id);
  assert.deepEqual(readShelf('recent'), ['dune', 'part-two', 'third-log', 'earlier', 'undated-a', 'undated-b']);
  assert.deepEqual(readShelf('earliest'), ['earlier', 'dune', 'part-two', 'third-log', 'undated-a', 'undated-b']);
});

test('new dated items follow each saved shelf direction, including same-day ties', () => {
  const lists = ['chronological', 'reverse', 'manual'];
  const media = [
    ['first', '2026-02-01'], ['undated', null], ['last', '2026-05-01'],
    ['new', '2026-04-01'], ['same-day', '2026-04-01'],
  ].map(([item_id, logged_on], position) => ({
    item_id, logged_on, lists, list_positions: Object.fromEntries(lists.map((id) => [id, position * 1000])),
  }));
  const shelves = [
    { shelf_id: 'chronological', datedItems: true, dateOrder: 'earliest' },
    { shelf_id: 'reverse', datedItems: true, dateOrder: 'recent' },
    { shelf_id: 'manual', datedItems: true, dateOrder: 'manual' },
  ];
  const indexed = indexShelfItems(media, media, shelves);
  const ids = (shelfId) => indexed.get(shelfId).map((item) => item.item_id);
  assert.deepEqual(ids('chronological'), ['first', 'new', 'same-day', 'last', 'undated']);
  assert.deepEqual(ids('reverse'), ['last', 'new', 'same-day', 'first', 'undated']);
  assert.deepEqual(ids('manual'), media.map((item) => item.item_id));
});

test('shelf star ordering respects half-stars, preserves ties and keeps unrated items last', () => {
  const items = shelfItems(8);
  const ratings = [null, 3.5, 5, 0.5, '3.5', undefined, 3.7, 1];
  const initial = createShelfDraft(items.map((item, index) => ({ ...item, star_rating: ratings[index] })));
  const ranks = (draft) => serializeShelfDraft(draft).map((item) => item.database_id);
  const highest = sortShelfDraftByStars(initial, 'highest');
  assert.deepEqual(ranks(highest), ['media-3', 'media-2', 'media-5', 'media-8', 'media-4', 'media-1', 'media-6', 'media-7']);
  assert.deepEqual(ranks(sortShelfDraftByStars(highest, 'lowest')), ['media-4', 'media-8', 'media-2', 'media-5', 'media-3', 'media-1', 'media-6', 'media-7']);
  assert.deepEqual(ranks(initial), items.map((item) => item.database_id));
  assert.equal(sortShelfDraftByStars(highest, 'highest'), highest);
});

test('logged dates are calendar days and use a full day-month-year label', () => {
  assert.equal(parseLoggedDateInput('9/2/2024'), '2024-02-09');
  assert.equal(parseLoggedDateInput('2024-02-29'), '2024-02-29');
  assert.equal(parseLoggedDateInput('29/02/2025'), null);
  assert.equal(todayLoggedDate(new Date(2026, 11, 10, 0, 5)), '2026-12-10');
  assert.equal(formatLoggedDate('2026-02-10'), '10 February 2026');
  assert.equal(formatLoggedDate('2026-01-01'), '1 January 2026');
  assert.equal(normalizeLoggedDate('2024-02-29'), '2024-02-29');
  for (const value of [null, '', '2026-02-29', '2026-2-9', '0000-01-01', '2026-02-10T00:00:00Z']) {
    assert.equal(normalizeLoggedDate(value), null);
    assert.equal(formatLoggedDate(value), '');
  }
});

test('library navigation groups by type until a custom order is saved', () => {
  const books = { id: 'books', type: 'book', created_at: '2026-01-01' };
  const films = { id: 'films', type: 'screen', created_at: '2026-01-02' };
  const moreFilms = { id: 'more-films', type: 'screen', created_at: '2026-01-03' };
  assert.deepEqual(sortLibraries([books, films, moreFilms]).map((row) => row.id), ['films', 'more-films', 'books']);
  assert.deepEqual(sortLibraries([{ ...books, navigationPosition: 1 }, moreFilms, { ...films, navigationPosition: 2 }]).map((row) => row.id), ['books', 'films', 'more-films']);
});

test('library snapshots preserve an item shared across libraries and replace stale shelf links', () => {
  const snapshot = {
    storage: 'supabase', collectionId: 'collection-a', loadedLibraries: ['home', 'destination'],
    mediaShelves: [{ shelf_id: 'a', library_id: 'home' }, { shelf_id: 'b', library_id: 'destination' }],
    media: [{ database_id: 'item', library_id: 'home', lists: ['a', 'b'], list_positions: { a: 1000, b: 2000 } }],
  };
  const destination = librarySnapshot(snapshot, 'destination');
  assert.deepEqual(destination.media[0].lists, ['a', 'b']);
  const merged = mergeSectionSnapshot(snapshot, { ...destination, media: [] });
  assert.deepEqual(merged.media[0].lists, ['a']);
  assert.deepEqual(merged.media[0].list_positions, { a: 1000 });
});

test('numbered shelves and fixed segments are shelf-scoped, responsive and migration-backed', async () => {
  const app = await read('src/App.jsx');
  const data = await read('src/supabase-data.js');
  const layout = await read('src/media-layout.css');
  const migration = await read('supabase/migrations/20260720040000_fixed_seven_item_shelf_sets.sql');
  const writes = await read('src/media-write.js');
  assert.match(app, /Numbered shelf/);
  assert.match(app, /numbered=\{shelf\.numbered\}/);
  assert.match(app, /shelfRank=\{numbered \?/);
  assert.match(app, /segmentIndex \* 14 \+ rowIndex \* 7 \+ itemIndex \+ 1/);
  assert.match(app, /window\.matchMedia\('\(max-width: 580px\)'\)/);
  assert.doesNotMatch(app, /<small>More items<\/small>/);
  assert.match(app, /segmentCount > 1 && <small>Sets/);
  assert.match(app, /setDisplayItems\(nextItems\.filter\([\s\S]*try \{ await onReorder[\s\S]*setDisplayItems\(previous\); throw error/);
  assert.match(app, /Your draft is still here; try again or cancel to restore the last saved order/);
  assert.match(data, /numbered: Boolean\(shelf\.is_numbered\)/);
  assert.match(layout, /grid-template-columns: repeat\(7, minmax\(var\(--shelf-card-min\), 1fr\)\)/);
  assert.match(layout, /--shelf-card-min: 68px/);
  assert.match(layout, /@container shelf-card \(max-width: 120px\)/);
  assert.match(layout, /@container shelf-card \(max-width: 150px\)[\s\S]*--reaction-inline-gap: 3px/);
  assert.match(layout, /@container shelf-card \(max-width: 76px\)[\s\S]*\.star-half \{ width: 3px/);
  assert.match(layout, /@container shelf-card \(max-width: 56px\)[\s\S]*flex-direction: column/);
  assert.match(layout, /@media \(max-width: 580px\)[\s\S]*--shelf-card-min: var\(--mobile-media-card-width\)/);
  assert.match(layout, /\.media-search-results \.search-results-grid[\s\S]*grid-auto-flow: column;[\s\S]*grid-template-rows: repeat\(2, auto\)/);
  assert.match(layout, /poster-segment\.has-divider::after[\s\S]*top: 3px;[\s\S]*bottom: 3px;/);
  assert.match(migration, /add column if not exists is_numbered boolean not null default false/);
  assert.match(migration, /row_number\(\) over \(partition by shelf_id order by segment_index, lane_index, lane_offset/);
  assert.match(migration, /public\.can_manage_collection\(collection_id\)/);
  assert.doesNotMatch(writes.match(/export async function reorderShelfMedia[\s\S]*?\n\}/)?.[0] || '', /for \(let index/);
});

test('text fields only autofocus outside mobile and touch-first layouts', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /return !window\.matchMedia\('\(max-width: 580px\), \(hover: none\) and \(pointer: coarse\)'\)\.matches/);
  const autofocusProps = [...app.matchAll(/\bautoFocus(?:=\{([^}]+)\})?/g)];
  assert.ok(autofocusProps.length > 0);
  for (const [, condition] of autofocusProps) {
    assert.match(condition ?? '', /shouldAutoFocusTextField\(\)$/);
  }
});

test('dialogs use browser history and shelf controls keep the requested phone layout', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  assert.match(app, /window\.history\.pushState\(marker, '', window\.location\.href\)/);
  assert.match(app, /window\.addEventListener\('popstate', closeFromHistory\)/);
  assert.match(app, /mediaRoomDialogEntry/);
  assert.match(app, /function MediaDrawer[\s\S]*useEscape\(tvSocialOpen \? closeSocial : onClose, !blockingDialog && !editing && !posterReviewOpen && !detailReviewOpen(?: && !canonicalDefaultsOpen)? && !shelvesOpen && !watchlistRequest && !mobileSocialOpen, tvSocialOpen\)/);
  assert.match(app, /<LightweightMarkdown className="drawer-description">\{hasDescription \? item\.description : 'No description has been added yet\.'\}<\/LightweightMarkdown>[\s\S]*hasDescription && hasNotes && <hr className="drawer-notes-divider" \/>[\s\S]*hasNotes && <MediaNote [^\n]+className="drawer-description drawer-notes"[^\n]+spoiler=\{item\.notes_spoiler\}/);
  assert.match(app, /className="drawer-item-actions"[\s\S]*drawer-collection-name[\s\S]*>Shelves<[\s\S]*Enrich poster[\s\S]*Enrich details[\s\S]*Move to Bin/);
  assert.match(app, /aria-label="Shelves"[\s\S]*<ListOrdered size=\{14\} \/>Shelves/);
  assert.match(styles, /\.drawer-collection-name\{[^}]*color:var\(--brand-brown\)/);
  assert.match(app, /function ShelfMembershipDialog[\s\S]*role="dialog"[\s\S]*group\.shelves\.map[\s\S]*toggle\(shelf\)/);
  assert.match(app, /const pagerOnlyActions = !canRemoveMirror && !canEdit && !canAdd && !canReorderShelf/);
  assert.match(app, /className=\{cls\('shelf-actions', pagerOnlyActions && 'pager-only'\)\}/);
  assert.match(app, /cls\('page media-page', data\.mainWatchlist \? 'main-watchlist-page' : 'collection-page'\)/);
  assert.match(styles, /\.shelf-head h2 span\{background:var\(--brand-brown\)\}/);
  assert.match(app, /className="shelf-action-group shelf-add-actions"/);
  assert.match(app, /className="shelf-mobile-top-row"[\s\S]*shelf-edit-actions[\s\S]*shelf-order-actions[\s\S]*className="shelf-mobile-bottom-row"[\s\S]*shelf-content-actions[\s\S]*shelf-add-actions[\s\S]*shelf-set-actions/);
  assert.match(app, /\(shelf\.ownerName \|\| shelf\.clubHomeMember \|\| shelf\.seasonal \|\| \(mobileShelfPaging && isMainWatchlist\)\) && 'main-watchlist-shelf'/);
  assert.match(app, /function ShelfEditDialog\(\{ shelf, collaborationCandidates = \[\], onCollaborationChange, canArrange, onArrange, canCurateMain, onToggleMain, canTransfer, onTransfer, onClose, onSave \}\)/);
  assert.match(app, /canTransfer && <section className="shelf-transfer-section" aria-labelledby="shelf-transfer-options-title">/);
  assert.match(app, /className=\{cls\('shelf-option-grid', onMainWatchlistChange && 'three-options'\)\}[\s\S]*>Numbered shelf<[\s\S]*>Include this in Main Watchlist<[\s\S]*>Dated items</);
  assert.match(app, />Move shelf<[\s\S]*>Copy shelf</);
  assert.doesNotMatch(app.slice(app.indexOf('function ShelfEditDialog'), app.indexOf('function ShelfTransferDialog')), /shelf-collaboration-dotted-strip/);
  assert.match(styles, /Shared popup shell:[\s\S]*fight-club-dotted-strip[\s\S]*background-color:var\(--popup-accent-background,#8b493e\);[\s\S]*background-size:7px 7px/);
  assert.match(styles, /--popup-accent-overlap-top:1px;[\s\S]*--popup-accent-overlap-right:1px;[\s\S]*--popup-accent-overlap-left:1px/);
  assert.match(styles, /:is\(\.media-drawer,\.collection-bin-drawer\)\{[\s\S]*--popup-accent-overlap-top:0px;[\s\S]*--popup-accent-overlap-right:0px/);
  assert.match(styles, /:is\(\.media-edit-dialog,\.record-dialog,\.search-modal,\.media-drawer,\.collection-bin-drawer\)\{overflow-x:clip\}/);
  assert.match(styles, /border-radius:inherit;[\s\S]*border-bottom-right-radius:0;[\s\S]*border-bottom-left-radius:0/);
  assert.doesNotMatch(styles, /\.media-drawer::before,\.collection-bin-drawer::before\{border-radius:0\}/);
  assert.match(app, /shelf-edit-main-watchlist[\s\S]*>Include this in Main Watchlist</);
  assert.match(app, /onMainWatchlistChange=\{canCurateMain \? async \(enabled\) => \{\s*const previous = mainWatchlist;\s*setMainWatchlist\(enabled\);\s*try \{ await onToggleMain\(enabled\); \} catch \{ setMainWatchlist\(previous\); \}/);
  const mediaShelf = app.slice(app.indexOf('function MediaShelf'), app.indexOf('function ArrangeShelfDialog'));
  assert.doesNotMatch(mediaShelf, /main-watchlist-toggle|Include this in Main Watchlist/);
  assert.match(styles, /\.shelf-heading-copy h2\{[^}]*color:var\(--brand-brown\);font-family:var\(--brand-serif\);font-size:30px/);
  assert.match(styles, /\.media-command-heading h1\{[^}]*color:var\(--brand-brown\);font-family:var\(--brand-serif\);font-size:30px/);
  assert.match(styles, /@media\(max-width:580px\)\{\.shelf-heading-copy h2,\.media-command-heading h1\{font-size:25px\}\.media-command-heading h1\{text-align:right\}\.watchlist-title-selector\{margin-left:auto\}\}/);
  assert.match(styles, /@media\(max-width:580px\)[\s\S]*\.shelf-title\{width:100%;justify-content:flex-end;text-align:right\}/);
  assert.match(styles, /@media\(max-width:580px\)[\s\S]*\.shelf-heading-copy\{justify-items:end\}/);
  assert.match(styles, /@media\(max-width:580px\)[\s\S]*\.shelf-actions\{[^}]*display:flex!important;flex-direction:column;flex-wrap:nowrap!important;align-items:flex-end!important;[^}]*gap:7px!important;[^}]*padding-left:0!important/);
  assert.match(styles, /@media\(max-width:580px\)[\s\S]*\.shelf-mobile-top-row,\.shelf-mobile-bottom-row\{display:flex;align-items:center;justify-content:flex-end;gap:7px;max-width:100%\}/);
  assert.match(styles, /@media\(max-width:580px\)\{[^}]*\}(?:\s+[^{}]+\{[^}]*\})*?\s+\.shelf-set-actions\{display:none\}/);
  assert.match(styles, /@media\(max-width:580px\)[\s\S]*\.shelf-actions\.pager-only \.shelf-mobile-top-row\{display:none\}/);
  assert.match(styles, /@media\(max-width:580px\)[\s\S]*\.shelf-actions\.pager-only\{justify-content:end!important\}/);
  assert.match(styles, /@media\(max-width:580px\)[\s\S]*\.shelf-actions\{[^}]*display:flex!important;flex-direction:row;flex-wrap:nowrap!important;align-items:center!important;justify-content:flex-end!important;gap:7px!important;[^}]*padding-left:0!important/);
  assert.match(styles, /@media\(max-width:580px\)[\s\S]*\.shelf-mobile-bottom-row \.shelf-content-actions\{display:none\}/);
  assert.match(styles, /@media\(max-width:580px\)[\s\S]*\.shelf-edit-mobile-actions\{display:grid;grid-template-columns:1fr;gap:8px/);
  assert.match(styles, /@media\(max-width:580px\)[\s\S]*\.main-watchlist-shelf \.shelf-head\{display:grid!important;grid-template-columns:minmax\(0,1fr\) auto;align-items:center!important;gap:12px\}/);
  assert.match(styles, /@media\(max-width:580px\)[\s\S]*\.main-watchlist-shelf \.shelf-title\{width:auto;min-width:0;justify-content:flex-start;text-align:left\}/);
  assert.match(styles, /@media\(max-width:580px\)[\s\S]*\.main-watchlist-shelf \.shelf-actions\{width:auto;margin-left:0;align-self:center\}/);
  assert.match(styles, /\.shelf-add-button svg\{position:absolute;left:50%;top:50%/);
  assert.match(styles, /\.main-watchlist-shelf \.shelf-heading-copy>small\{font-size:10px\}/);
  assert.match(styles, /@media\(min-width:761px\)[\s\S]*\.main-watchlist-page \.main-watchlist-shelf \.shelf-actions\.pager-only\{[^}]*margin-right:3\.5%;[^}]*align-self:flex-end/);
  assert.match(styles, /@media\(min-width:761px\)[\s\S]*\.collection-page \.shelf-actions\{margin-right:3\.5%\}/);
  assert.match(styles, /@media\(max-width:580px\)[\s\S]*\.main-watchlist-page \.media-command-heading h1\{text-align:left\}[\s\S]*\.main-watchlist-page \.watchlist-title-selector\{margin-left:0\}/);
  assert.match(styles, /@media\(max-width:580px\)[\s\S]*\.collection-page \.shelf-title\{justify-content:flex-start;text-align:left\}[\s\S]*\.collection-page \.shelf-actions\{justify-content:flex-start!important\}/);
});

test('sign in password visibility can be toggled accessibly', async () => {
  const app = await read('src/App.jsx');
  const styles = await read('src/public.css');
  assert.match(app, /const \[passwordVisible, setPasswordVisible\] = useState\(false\)/);
  assert.match(app, /type=\{passwordVisible \? 'text' : 'password'\}/);
  assert.match(app, /<label htmlFor="account-password">Password<\/label>/);
  assert.match(app, /<input id="account-password"/);
  assert.match(app, /aria-label=\{passwordVisible \? 'Hide password' : 'Show password'\}/);
  assert.match(app, /aria-pressed=\{passwordVisible\}/);
  assert.match(app, /setPasswordVisible\(\(visible\) => !visible\)/);
  assert.match(styles, /\.password-visibility-toggle\s*\{/);
  assert.match(styles, /\.password-visibility-toggle:focus-visible\s*\{/);
});

test('numbered ranks stay on memberships and can differ between source shelves', () => {
  const mapped = mapSnapshot(
    { id: 'collection', owner_id: 'owner', title: 'Collection' },
    [
      { id: 'shelf-a', section: 'screen', name: 'A', is_numbered: true, position: 1000 },
      { id: 'shelf-b', section: 'screen', name: 'B', is_numbered: true, position: 2000 },
    ],
    [{ id: 'media-a', type: 'film', title: 'Same record', platforms: [], genres: [] }],
    [
      { shelf_id: 'shelf-a', media_item_id: 'media-a', position: 2000 },
      { shelf_id: 'shelf-b', media_item_id: 'media-a', position: 5000 },
    ],
  );
  assert.equal(mapped.mediaShelves.every((shelf) => shelf.numbered), true);
  assert.deepEqual(mapped.media[0].list_positions, { 'shelf-a': 2000, 'shelf-b': 5000 });
});
test('the media drawer retains the opening shelf for item moves without browsing buttons', async () => {
  const app = await read('src/App.jsx');
  assert.doesNotMatch(app, /aria-label="(?:Previous|Next) media item"/);
  assert.match(app, /originShelfId=\{selectedMediaOriginShelfId\}/);
  assert.match(app, /sourceShelves\.find\(\(shelf\) => shelf\.shelf_id === originShelfId\)/);
});

test('Easter egg matching uses provider IDs and punctuation-tolerant bounded title fallbacks', () => {
  assert.equal(normalizeEasterEggTitle('  POKÉMON:  Detective—Pikachu! '), 'pokemon detective pikachu');
  assert.equal(matchesEasterEgg({ title: 'Unrecognised import', external_ids: { tmdb: 'movie:550' } }, 'fightClub'), true);
  assert.equal(matchesEasterEgg({ title: 'Empire Strikes Back' }, 'starWars'), true);
  assert.equal(matchesEasterEgg({ title: 'The Empire Strikes Back' }, 'starWars'), true);
  assert.equal(matchesEasterEgg({ title: 'Return of the Jedi' }, 'starWars'), true);
  assert.equal(matchesEasterEgg({ title: 'Unrecognised import', external_ids: { tmdb: 'movie:1891' } }, 'starWars'), true);
  assert.equal(matchesEasterEgg({ title: 'Empire Records' }, 'starWars'), false);
  assert.equal(matchesEasterEgg({ title: 'Pokémon: The First Movie' }, 'pokemon'), true);
  assert.equal(matchesEasterEgg({ title: 'Pokemon Detective Pikachu' }, 'pokemon'), true);
  assert.equal(matchesEasterEgg({ title: 'Indiana Jones and the Last Crusade' }, 'indianaJones'), true);
  assert.equal(matchesEasterEgg({ title: 'Mission: Impossible — Fallout' }, 'missionImpossible'), true);
  assert.equal(matchesEasterEgg({ title: 'Saw II' }, 'saw'), true);
  assert.equal(matchesEasterEgg({ title: 'Seesaw' }, 'saw'), false);
  assert.equal(matchesEasterEgg({ title: 'Minecraft Dungeons' }, 'minecraft'), true);
  assert.equal(matchesEasterEgg({ title: 'The Lord of the Rings: The Two Towers' }, 'lordOfTheRings'), true);
  assert.equal(matchesEasterEgg({ title: 'The Hobbit: The Two Towers' }, 'lordOfTheRings'), false);
  assert.equal(matchesEasterEgg({ title: 'The Room Where It Happened' }, 'theRoom'), false);
  assert.equal(successfulBinToast({ title: 'Terminator 2: Judgment Day', type: 'film' }), 'Media moved to Bin. Hasta la vista.');
  assert.equal(successfulBinToast({ title: 'The Terminator', type: 'book' }), 'Media moved to Bin.');
});

test('personal heart transformations require the current user to have hearted the item', () => {
  const item = { title: 'Fight Club', likes: [{ id: 'someone-else' }] };
  assert.equal(heartTransformationFor(item, 'current-user'), null);
  assert.equal(heartTransformationFor({ ...item, likes: [...item.likes, { id: 'current-user' }] }, 'current-user'), 'fight-club');
  assert.equal(heartTransformationFor({ title: 'The Hobbit', likes: [{ id: 'current-user' }] }, 'current-user'), null);
  assert.equal(heartTransformationFor({ title: 'The Lord of the Rings: The Return of the King', likes: [{ id: 'current-user' }] }, 'current-user'), 'one-ring');
  assert.equal(heartTransformationFor({ title: 'Shrek', likes: [{ id: 'current-user' }] }, 'current-user'), 'shrek');
  assert.equal(heartTransformationFor({ title: 'Spider-Man: Into the Spider-Verse', likes: [{ id: 'current-user' }] }, 'current-user'), null);
  assert.equal(heartTransformationFor({ title: 'Pokémon: The First Movie', likes: [{ id: 'current-user' }] }, 'current-user'), 'pokemon');
  assert.equal(heartTransformationFor({ title: 'Minecraft', likes: [{ id: 'someone-else' }] }, 'current-user'), null);
  assert.equal(heartTransformationFor({ title: 'Minecraft: Story Mode', likes: [{ id: 'current-user' }] }, 'current-user'), 'minecraft');
  assert.equal(heartTransformationFor({ title: 'Minecraft', likes: [] }, 'current-user'), null);
});

test('Fight Club cooldown and themed confirmation controller are per-user, sequential, and non-overlapping', () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const now = 2_000_000_000_000;
  assert.equal(claimFightClubSequence({ storage, userId: 'user-a', now, random: () => 0 }), true);
  assert.equal(claimFightClubSequence({ storage, userId: 'user-a', now: now + FIGHT_CLUB_SHOWN_COOLDOWN_MS - 1, random: () => 0 }), false);
  assert.equal(claimFightClubSequence({ storage, userId: 'user-b', now, random: () => 0 }), true);

  const scheduled = [];
  const prompts = [];
  const controller = createFightClubSequenceController({
    onDialogChange: (prompt) => prompts.push(prompt),
    schedule: (work, delay) => { scheduled.push({ work, delay }); return scheduled.length; },
    cancelSchedule: () => {},
  });
  const freshStorage = { getItem: () => null, setItem: () => {} };
  assert.equal(controller.trigger({ item: { title: 'Fight Club' }, storage: freshStorage, userId: 'user', now, random: () => 0 }), true);
  assert.equal(controller.trigger({ item: { title: 'Fight Club' }, storage: freshStorage, userId: 'user', now, random: () => 0 }), false);
  scheduled.shift().work();
  assert.deepEqual(prompts, [{ step: 1, message: FIGHT_CLUB_MESSAGES[0] }]);
  assert.equal(controller.confirm(), true);
  assert.equal(prompts.at(-1), null);
  assert.equal(scheduled[0].delay, 1000);
  scheduled.shift().work();
  assert.deepEqual(prompts.at(-1), { step: 2, message: FIGHT_CLUB_MESSAGES[1] });
  assert.equal(controller.confirm(), true);
  assert.equal(prompts.at(-1), null);
  assert.equal(controller.isActive(), false);
});

test('active Admin Mode bypasses Fight Club cooldown without granting the bypass to an admin account alone', async () => {
  const app = await read('src/App.jsx');
  assert.match(app, /const isAdmin = isAdminAccount && viewAsAdmin && !sharedMode/);
  assert.match(app, /triggerFightClubEasterEgg[\s\S]*bypassCooldown: isAdmin/);

  const scheduled = [];
  const prompts = [];
  const controller = createFightClubSequenceController({
    onDialogChange: (prompt) => prompts.push(prompt),
    schedule: (work, delay) => { scheduled.push({ work, delay }); return scheduled.length; },
    cancelSchedule: () => {},
  });
  const blockedStorage = {
    getItem: () => JSON.stringify({ lastShown: 2_000_000_000_000 }),
    setItem: () => { throw new Error('cooldown storage must not be mutated'); },
  };
  assert.equal(controller.trigger({
    item: { title: 'Fight Club' },
    storage: blockedStorage,
    userId: 'admin',
    now: 2_000_000_000_001,
    random: () => 1,
    bypassCooldown: true,
  }), true);
  scheduled.shift().work();
  assert.equal(prompts.at(-1).message, FIGHT_CLUB_MESSAGES[0]);
});

test('Fight Club Easter eggs are scheduled only after persistence and do not await the client-only sequence', async () => {
  let releaseEasterEgg;
  const pendingEasterEgg = new Promise((resolve) => { releaseEasterEgg = resolve; });
  const order = [];
  const result = await persistThenScheduleEasterEgg(
    async () => { order.push('persisted'); return 'saved'; },
    () => { order.push('scheduled'); return pendingEasterEgg; },
  );
  assert.equal(result, 'saved');
  assert.deepEqual(order, ['persisted', 'scheduled']);
  releaseEasterEgg();
});

test('drawer quotes appear only for randomizer selections', () => {
  assert.equal(drawerQuoteFor({ title: 'Star Wars: Episode IV — A New Hope' }), null);
  assert.equal(drawerQuoteFor({ title: 'The Room' }), null);
  assert.equal(drawerQuoteFor({ title: 'The Lord of the Rings: The Fellowship of the Ring' }), null);
  assert.equal(drawerQuoteFor({ title: 'The Hobbit: An Unexpected Journey' }), null);
  assert.equal(drawerQuoteFor({ title: 'The Matrix' }), null);
  const randomizerQuotes = [
    ['Star Wars: Episode IV — A New Hope', 'A surprise to be sure, but a welcome one.'],
    ['Empire Strikes Back', 'A surprise to be sure, but a welcome one.'],
    ['The Room', 'Anyway, how is your sex life?'],
    ['The Lord of the Rings: The Fellowship of the Ring', 'You have my sword.'],
    ['The Matrix', 'The choice has already been made.'],
    ['Indiana Jones and the Dial of Destiny', 'It had to be this one.'],
    ['Mission: Impossible — Dead Reckoning', 'Your mission, should you choose to accept it…'],
    ['Saw X', 'I want to watch a movie.'],
    ['Pokémon Legends: Arceus', 'I choose you!'],
    ['Forrest Gump', 'You never know what you’re gonna get.'],
    ['Grand Theft Auto V', 'Ah shit, here we go again.'],
    ['The Legend of Zelda: Tears of the Kingdom', 'It’s dangerous to go alone! Take this.'],
    ['Fallout: New Vegas', 'The game was rigged from the start.'],
    ['The Elder Scrolls V: Skyrim Special Edition', 'Hey, you. You’re finally awake.'],
  ];
  for (const [title, quote] of randomizerQuotes) {
    assert.equal(drawerQuoteFor({ title }, { randomizer: true }), quote);
  }
  assert.equal(drawerQuoteFor({ title: 'Arrival' }), null);
});

test('drawer quote is conditionally rendered above the poster and Fight Club uses one themed confirmation action', async () => {
  const [app, publicCss, mediaCss] = await Promise.all([
    read('src/App.jsx'),
    read('src/public.css'),
    read('src/media-layout.css'),
  ]);
  assert.match(app, /<div className="drawer-poster">\s*\{easterEggQuote && <blockquote className="drawer-easter-quote">[\s\S]*?\{item\.poster_url/);
  assert.match(publicCss, /\.drawer-poster>\.drawer-easter-quote\{[^}]*width:100%[^}]*text-align:center[^}]*overflow-wrap:anywhere/);
  assert.match(app, /function FightClubDialog[\s\S]*role="alertdialog"[\s\S]*aria-modal="true"[\s\S]*<button ref=\{buttonRef\}[^>]*>OK<\/button>/);
  assert.match(app, /function FightClubDialog[\s\S]*event\.key === 'Escape'[\s\S]*event\.key === 'Tab'[\s\S]*previouslyFocused\.focus\(\)/);
  assert.match(app, /const openMediaDrawer = \(itemId, originShelfId = null, sequence = null, randomizerSelected = false\)/);
  assert.match(app, /onOpen=\{\(itemId\) => openMedia\(itemId, shelf\.shelf_id\)\}/);
  assert.match(app, /openMedia\(picked\.item_id, originShelfId, null, true\)/);
  assert.match(app, /setRandomizerSelectionId\(null\)/);
  assert.doesNotMatch(app.match(/function FightClubDialog[\s\S]*?\n\}/)?.[0] || '', />Cancel</);
  assert.doesNotMatch(app, /window\.alert/);
  assert.doesNotMatch(app, /spider-heart|spider-verse|THWIP!/);
  assert.doesNotMatch(mediaCss, /\.spider-heart/);
  assert.match(mediaCss, /\.minecraft-heart i/);
});

test('Everything Everywhere drawer sequence preselects other screen items and always finishes on the selected film', async () => {
  const selected = { item_id: 'everything', type: 'film', title: 'Everything Everywhere All at Once' };
  const items = [
    selected,
    { item_id: 'one', type: 'film', title: 'One' },
    { item_id: 'two', type: 'television', title: 'Two' },
    { item_id: 'book', type: 'book', title: 'Book' },
  ];
  const sequence = buildEverythingEverywhereSequence(items, selected, { random: () => 0, flashCount: 6 });
  assert.deepEqual(sequence.map((item) => item.item_id), ['two', 'one', 'everything']);
  const visible = [];
  const finalItem = await playDrawerSequence(sequence, (item) => visible.push(item.item_id), { wait: async () => {} });
  assert.equal(finalItem, selected);
  assert.equal(visible.at(-1), 'everything');
  assert.deepEqual(buildEverythingEverywhereSequence(items, selected, { reducedMotion: true }), [selected]);
});

test('Sydney season and rotation boundaries use calendar dates across year changes and daylight saving', async () => {
  const { CHRISTMAS, eventInSeason, nextSydneyMidnight, sydneyCalendarDay, validCalendarDay } = await import('../src/home-update.js');
  const boundaries = [
    ['2026-11-30T12:59:59Z', '2026-11-30', false],
    ['2026-11-30T13:00:00Z', '2026-12-01', true],
    ['2026-12-24T13:00:00Z', '2026-12-25', true],
    ['2026-12-27T12:59:59Z', '2026-12-27', true],
    ['2026-12-27T13:00:00Z', '2026-12-28', false],
    ['2026-12-31T13:00:00Z', '2027-01-01', false],
    ['2027-11-30T13:00:00Z', '2027-12-01', true],
  ];
  for (const [time, day, inSeason] of boundaries) {
    assert.equal(sydneyCalendarDay(new Date(time)), day);
    assert.equal(eventInSeason(CHRISTMAS, day), inSeason);
  }
  for (const [from, next] of [
    ['2026-10-03T06:00:00Z', '2026-10-03T14:00:00.000Z'],
    ['2026-10-03T14:00:00Z', '2026-10-04T13:00:00.000Z'],
    ['2027-04-03T07:30:00Z', '2027-04-03T13:00:00.000Z'],
    ['2027-04-03T13:00:00Z', '2027-04-04T14:00:00.000Z'],
  ]) {
    assert.equal(new Date(nextSydneyMidnight(new Date(from))).toISOString(), next);
  }
  assert.equal(validCalendarDay('2028-02-29'), true);
  assert.equal(validCalendarDay('2027-02-29'), false);
  assert.equal(validCalendarDay('2026-12-00'), false);
});

test('New Year, Valentine, Easter, April Fools and Halloween themes follow their shelf windows at Sydney midnight', async () => {
  const { aprilFoolsThemeForDay, easterThemeForDay, halloweenThemeForDay, newYearThemeForDay, valentineThemeForDay, scheduledHomeShelves } = await import('../src/home-shelf-calendar.js');
  const { sydneyCalendarDay } = await import('../src/home-update.js');
  for (const [shelfId, themeForDay, boundaries] of [
    ['seasonal-new-year', newYearThemeForDay, [
      ['2026-12-26T13:00:00Z', false],
      ['2026-12-27T12:59:59Z', false],
      ['2026-12-27T13:00:00Z', true],
      ['2026-12-31T13:00:00Z', true],
      ['2027-01-01T12:59:59Z', true],
      ['2027-01-01T13:00:00Z', false],
      ['2027-12-27T13:00:00Z', true],
      ['2028-01-01T13:00:00Z', false],
    ]],
    ['seasonal-valentines', valentineThemeForDay, [
      ['2027-02-10T12:59:59Z', false],
      ['2027-02-10T13:00:00Z', true],
      ['2027-02-17T12:59:59Z', true],
      ['2027-02-17T13:00:00Z', false],
      ['2028-02-13T13:00:00Z', true],
    ]],
    ['seasonal-easter', easterThemeForDay, [
      ['2027-03-20T12:59:59Z', false],
      ['2027-03-20T13:00:00Z', true],
      ['2027-04-01T01:00:00Z', true],
      ['2027-04-03T12:59:59Z', true],
      ['2027-04-03T13:00:00Z', false],
      ['2028-04-08T13:59:59Z', false],
      ['2028-04-08T14:00:00Z', true],
      ['2028-04-22T13:59:59Z', true],
      ['2028-04-22T14:00:00Z', false],
    ]],
    ['seasonal-april-fools', aprilFoolsThemeForDay, [
      ['2027-03-31T12:59:59Z', false],
      ['2027-03-31T13:00:00Z', true],
      ['2027-04-07T13:59:59Z', true],
      ['2027-04-07T14:00:00Z', false],
      ['2028-03-31T12:59:59Z', false],
      ['2028-03-31T13:00:00Z', true],
      ['2028-04-07T13:59:59Z', true],
      ['2028-04-07T14:00:00Z', false],
    ]],
    ['seasonal-halloween', halloweenThemeForDay, [
      ['2027-09-30T13:59:59Z', false],
      ['2027-09-30T14:00:00Z', true],
      ['2027-10-02T15:59:59Z', true],
      ['2027-10-02T16:00:00Z', true],
      ['2027-10-31T12:59:59Z', true],
      ['2027-10-31T13:00:00Z', false],
      ['2028-09-30T13:59:59Z', false],
      ['2028-09-30T14:00:00Z', true],
      ['2028-10-31T12:59:59Z', true],
      ['2028-10-31T13:00:00Z', false],
    ]],
  ]) {
    for (const [instant, expected] of boundaries) {
      const day = sydneyCalendarDay(new Date(instant));
      assert.equal(themeForDay(day), expected, instant);
      assert.equal(scheduledHomeShelves(day).some(({ id }) => id === shelfId), expected, instant);
    }
  }
});

test('Christmas in July recurs at Sydney midnight and supports one gated shelf preview', async () => {
  const { christmasInJulyThemeForDay, scheduledHomeShelves } = await import('../src/home-shelf-calendar.js');
  const { CHRISTMAS_IN_JULY } = await import('../src/home-shelf-definitions.js');
  const { CHRISTMAS, eventInSeason, sydneyCalendarDay } = await import('../src/home-update.js');
  for (const year of [2027, 2028]) {
    for (const [instant, expected] of [
      ['07-11T13:59:59Z', false], ['07-11T14:00:00Z', true],
      ['07-18T13:59:59Z', true], ['07-18T14:00:00Z', false],
    ]) {
      const day = sydneyCalendarDay(new Date(year + '-' + instant));
      assert.equal(christmasInJulyThemeForDay(day), expected);
      assert.equal(eventInSeason(CHRISTMAS, day), false);
      assert.equal(scheduledHomeShelves(day).some(({ id }) => id === CHRISTMAS_IN_JULY.id), false);
      const shelves = scheduledHomeShelves(day, { includeChristmasInJuly: expected });
      assert.equal(shelves.filter(({ id }) => id === CHRISTMAS_IN_JULY.id).length, Number(expected));
    }
  }
  const previewDay = '2027-12-15';
  const preview = scheduledHomeShelves(previewDay, { includeChristmasInJuly: true });
  const julyShelf = preview.find(({ id }) => id === CHRISTMAS_IN_JULY.id);
  assert.equal(julyShelf.title, 'Christmas in July');
  assert.equal(julyShelf.tier, 'major');
  assert.equal(julyShelf.subtitle, 'Australian Christmas stories, Christmas favourites and Australian film & TV · 12 July – 18 July');
  assert.equal(christmasInJulyThemeForDay(previewDay), false);
  assert.equal(eventInSeason(CHRISTMAS, previewDay), true);
});

test('Home preserves source memberships and rotates members as groups after the topmost and Christmas shelves', async () => {
  const { CHRISTMAS, presentClubHome, rotatedMemberShelfOrder } = await import('../src/home-update.js');
  const shelf = (shelf_id, name, sourceOwnerId, sourceOwnerName) => ({ shelf_id, name, sourceOwnerId, sourceOwnerName, ownerName: 'Previous name' });
  const topmost = { shelf_id: 'main-priority-watchlist', name: 'Watchlist', virtual: true };
  const mediaShelves = [
    topmost,
    shelf('casey', 'Watchlist', 'c', 'Casey'),
    shelf('eddie', 'Watchlist', 'a', 'Eddie'),
    shelf('also-eddie', 'Weekend Picks', 'a', 'Eddie'),
    shelf('ben', 'Watchlist', 'b', 'Ben'),
  ];
  const item = { database_id: 'film', item_id: 'existing', collection_id: 'eddie-collection', title: 'Home Alone', owned: true, demandCount: 2, lists: [topmost.shelf_id, 'eddie'], list_positions: { eddie: 444 } };
  const snapshot = { mediaShelves, media: [item], collectionOwnerNames: {
    'eddie-collection': 'Eddie', 'kit-collection': 'Kit',
  } };
  const order = (memberIds, day) => rotatedMemberShelfOrder(mediaShelves, memberIds, day).map(({ shelf_id }) => shelf_id);
  assert.deepEqual(order(['c', 'a', 'b'], '2026-12-20'), [topmost.shelf_id, 'eddie', 'also-eddie', 'ben', 'casey']);
  assert.deepEqual(order(['b', 'c', 'a'], '2026-12-21'), [topmost.shelf_id, 'ben', 'casey', 'eddie', 'also-eddie']);
  assert.deepEqual(order(['a', 'c', 'b'], '2026-12-27'), order(['a', 'b', 'c'], '2026-12-21'));
  assert.deepEqual(order(['a', 'b', 'c'], '2026-12-28'), [topmost.shelf_id, 'casey', 'eddie', 'also-eddie', 'ben']);
  const options = { clubName: 'The Boys', memberIds: ['c', 'b', 'a'], day: '2026-12-21' };
  const home = presentClubHome(snapshot, { ...options, christmasItems: [
    { id: 'film', watchlisted: true, card: { title: 'Duplicate projection' } },
    { id: 'television', watchlisted: false, card: { title: 'A Christmas Series', collection_id: 'kit-collection' } },
  ] });
  assert.deepEqual(home.mediaShelves.map(({ name }) => name), [
    'The Boys Watchlist', 'Home for Christmas', 'Ben Watchlist', 'Casey Watchlist', 'Eddie Watchlist', 'Eddie Watchlist',
  ]);
  assert.equal(home.mediaShelves.at(-1).subtitle, 'Weekend Picks');
  assert.equal(home.mediaShelves[1].seasonal, true);
  assert.equal(home.mediaShelves[1].virtual, true);
  assert.equal(home.media[0].demandCount, 2);
  assert.equal(home.media[0].list_positions.eddie, 444);
  assert.equal(home.media[0].owned, true);
  assert.equal(home.media[0].seasonalWatchlisted, true);
  assert.equal(home.media[1].seasonalWatchlisted, false);
  assert.equal(home.media[0].seasonalCollectionOwner, 'Eddie');
  assert.equal(home.media[1].seasonalCollectionOwner, 'Kit');
  assert.deepEqual(home.media[1].lists, [CHRISTMAS.id]);
  assert.deepEqual(snapshot.media[0].lists, [topmost.shelf_id, 'eddie']);
  assert.deepEqual(presentClubHome(snapshot, { ...options, christmasItems: [] }).mediaShelves.map(({ shelf_id }) => shelf_id),
    [topmost.shelf_id, 'ben', 'casey', 'eddie', 'also-eddie']);
});

test('Wrapped deduplicates typed works, preserves missing observations and excludes private titles from club statistics', async () => {
  const { buildWrappedModel } = await import('../src/wrapped-model.js');
  const { clubScenes, personalScenes, viewMetric } = await import('../src/wrapped-programme.js');
  const people = [{ id: 'a', name: 'Avery' }, { id: 'b', name: 'Blair' }, { id: 'c', name: 'Charlie' }];
  const libraries = people.map(({ id }) => ({ id: 'library-' + id, owner_id: id, name: 'Film & TV' }));
  const make = (id, owner, patch = {}) => ({
    id, owner_id: owner, collection_id: owner, library_id: 'library-' + owner, title: 'A Common Film',
    type: 'film', year: 2021, runtime: 112, star_rating: 5, ...patch,
  });
  const items = [
    make('a1', 'a', { logged_on: '2026-02-01' }), make('a2', 'a'), make('b1', 'b', { star_rating: 4 }),
    make('b2', 'b', { title: 'A Common Film', type: 'television', runtime: 42, star_rating: null }),
    make('private', 'a', { title: 'Private Title', personal: true }),
    make('old', 'a', { title: 'Past Year', logged_on: '2026-01-01' }),
  ];
  const shelves = [
    { id: '2026a', owner_id: 'a' }, { id: '2026b', owner_id: 'a' }, { id: '2025a', owner_id: 'a' },
    { id: 'private-a', owner_id: 'a', personal: true }, { id: 'watch-a', owner_id: 'a', included: true },
    { id: 'watch-b', owner_id: 'b', included: true }, { id: 'owned-a', owner_id: 'a' },
  ];
  const memberships = [
    ['2026a', 'a1'], ['2026b', 'a2'], ['2025a', 'old'], ['private-a', 'private'], ['watch-a', 'a1'], ['watch-b', 'b1'], ['owned-a', 'a2'],
  ].map(([shelf_id, media_item_id]) => ({ shelf_id, media_item_id }));
  const sources = ['2026a', '2026b', '2025a'].map((id) => ({ shelf_id: id, classification: 'watched', history_year: Number(id.slice(0, 4)) }));
  sources.push({ shelf_id: 'owned-a', classification: 'ownership', history_year: 0 });
  const payload = {
    schemaVersion: 1, year: 2026, members: people, libraries, items, memberships, shelves, sources,
    matches: [['a1', 'a2', 2], ['a1', 'b1', 2], ['a2', 'b1', 2]],
    reactions: [{ item_id: 'a1', user_id: 'a', kind: 'priority' }, { item_id: 'private', user_id: 'a', kind: 'like' }],
  };
  const result = buildWrappedModel(payload, 'a');
  const value = (subject, id) => subject.metrics.find((row) => row.id === id).value;
  assert.equal(value(result.personal, 'history.films'), 1);
  assert.equal(value(result.personal, 'history.runtime'), 112);
  assert.equal(value(result.personal, 'history.dated'), 1);
  assert.equal(value(result.people[0], 'rating.count'), 2);
  assert.equal(value(result.people[1], 'history.films'), null);
  assert.equal(value(result.people[2], 'rating.mean'), null);
  assert.equal(result.averages['history.films'].sample, 1);
  assert.equal(result.comparisons[0].score, null);
  assert.equal(result.topmost.length, 1);
  assert.equal(result.topmost[0].interest, 2);
  assert.equal(result.topmost[0].explicit.length, 1);
  assert.equal(result.topmost[0].virtual.length, 2);
  assert.deepEqual(result.topmost[0].priorities, [{ id: 'a', display_name: 'Avery' }]);
  assert.deepEqual(result.topmost[0].watchDemand.map(({ id }) => id).sort(), ['a', 'b']);
  assert.deepEqual(result.personal.works.find(({ id }) => id === 'private').likes, [{ id: 'a', display_name: 'Avery' }]);
  assert.equal(result.works.some(({ title }) => title === 'Private Title'), false);
  assert.equal(result.personal.works.some(({ title }) => title === 'Private Title'), true);
  assert.equal(result.works.some(({ type }) => type === 'television'), true);
  assert.deepEqual(buildWrappedModel(payload, 'a').awards, result.awards);
  assert.equal(viewMetric(result.personal, 'catalogue.owned').label, 'Items owned');
  assert.equal(value(result.personal, 'catalogue.owned'), 1);
  assert.ok(!personalScenes(result.people[1], 2026).some((scene) =>
    scene.metrics?.some((row) => row.id === 'history.films')));
  assert.ok(personalScenes(result.personal, 2026).some((scene) =>
    scene.collection?.titles.some((item) => item.title === 'Private Title')));
  for (const scene of clubScenes(result, 'Example Club')) {
    const works = [scene.collection, ...(scene.collections ?? [])].flatMap((collection) => collection?.titles ?? []);
    assert.ok(works.every((item) => item.title !== 'Private Title'));
    assert.ok((scene.awards ?? []).flatMap((award) => award.titles ?? []).every((item) => item.title !== 'Private Title'));
  }
});

test('personal Wrapped ranks up to seven unique rated works across the collection', async () => {
  const { buildWrappedModel } = await import('../src/wrapped-model.js');
  const { personalScenes } = await import('../src/wrapped-programme.js');
  const items = [
    { id: 'high', title: 'High Rating', type: 'film', star_rating: 5 },
    { id: 'unrated', title: 'Unrated', type: 'film', star_rating: null },
    { id: 'tv', title: 'Limited Series', type: 'television', star_rating: 0.5 },
    { id: 'old-copy', title: 'Screen Story', type: 'film', star_rating: '0.5', updated_at: '2026-01-01' },
    { id: 'new-copy', title: 'Screen Story', type: 'film', star_rating: '1.5', updated_at: '2026-02-01' },
    { id: 'game', title: 'Game', type: 'game', star_rating: 2 },
    { id: 'book', title: 'Story', type: 'book', star_rating: 1 },
    { id: 'audio', title: 'Story', type: 'other', star_rating: 1, personal: true },
    { id: 'another-book', title: 'Another Book', type: 'book', star_rating: 2 },
    { id: 'another-game', title: 'Another Game', type: 'game', star_rating: 2.5 },
  ].map((item) => ({ ...item, owner_id: 'a', collection_id: 'a', library_id: item.type }));
  const payload = {
    year: 2026, members: [{ id: 'a', name: 'Avery' }],
    items, libraries: [], shelves: [], memberships: [], sources: [], reactions: [], matches: [['old-copy', 'new-copy']],
  };
  const person = (entries) => buildWrappedModel({ ...payload, items: entries }, 'a').personal;
  const ranking = (entries) => person(entries).lowestRated.map(({ work, star_rating }) => [work, star_rating]);
  const expected = [
    ['tv', 0.5], ['audio', 1], ['book', 1], ['new-copy', 1.5], ['another-book', 2], ['game', 2], ['another-game', 2.5],
  ];
  assert.deepEqual(ranking(items), expected);
  assert.deepEqual(ranking([...items].reverse()), expected);
  assert.deepEqual(ranking(items.filter(({ id }) => id === 'unrated' || id === 'high')), [['high', 5]]);
  assert.deepEqual(ranking(items.filter(({ id }) => id === 'unrated')), []);
  const roughCuts = (id) => personalScenes(person(items.filter((item) => item.id === id)), 2026)
    .find((scene) => scene.kind === 'rough-cuts');
  assert.match(roughCuts('high').copy, /gets good reviews/);
  assert.equal(roughCuts('unrated'), undefined);
});

test('sample Wrapped uses an independent fictional club and generated data for Admin', async () => {
  const { buildWrappedModel } = await import('../src/wrapped-model.js');
  const { clubScenes, memberContributions, personalScenes, viewMetric } = await import('../src/wrapped-programme.js');
  const { SAMPLE_VIEWER_ID, SAMPLE_CLUB, sampleWrapped } = await import('../src/wrapped-sample.js');
  const random = (initial) => {
    let seed = initial;
    return () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
  };
  const payload = sampleWrapped(random(101));
  const model = buildWrappedModel(payload, SAMPLE_VIEWER_ID);
  assert.equal(SAMPLE_CLUB.name, 'The Fictional Film Society');
  assert.equal(model.personal.name, 'Admin');
  assert.deepEqual(model.people.map(({ name }) => name), ['Admin', 'Morgan Vale', 'Riley Quill', 'Alex Vesper']);
  assert.ok(model.comparisons.length && model.awards.length && model.topmost.length);
  assert.deepEqual(model.awards, buildWrappedModel(sampleWrapped(random(101)), SAMPLE_VIEWER_ID).awards);
  assert.notDeepEqual(payload.items, sampleWrapped(random(202)).items);
  const films = memberContributions(model, 'history.films');
  assert.deepEqual(films.map(({ rank, tied }) => [rank, tied]), [[1, false], [2, true], [2, true]]);
  assert.equal(viewMetric(model.people[3], 'history.films').value, null);
  assert.ok(Math.abs(films.reduce((total, { share }) => total + share, 0) - 100) < 1e-9);
  const games = memberContributions(model, 'history.games');
  assert.deepEqual(games.map(({ rank }) => rank), [1, 2, 2, 4]);
  assert.ok(games[0].difference > 0 && games.at(-1).difference < 0);
  assert.equal(viewMetric(model, 'club.played').value, games.reduce((total, { value }) => total + value, 0));
  assert.deepEqual(model.awards.find(({ name }) => name === 'The High Score').winnerIds,
    games.filter(({ rank }) => rank === 1).map(({ memberId }) => memberId));
  const tiedPayload = structuredClone(payload);
  const leadShelves = new Set(tiedPayload.shelves.filter((shelf) => shelf.owner_id === games[0].memberId).map((shelf) => shelf.id));
  const playShelf = tiedPayload.sources.find((source) => source.classification === 'played' && leadShelves.has(source.shelf_id)).shelf_id;
  const removed = tiedPayload.memberships.filter((entry) => entry.shelf_id === playShelf).slice(0, 2);
  tiedPayload.memberships = tiedPayload.memberships.filter((entry) => !removed.includes(entry));
  const tied = buildWrappedModel(tiedPayload, SAMPLE_VIEWER_ID).awards.find(({ name }) => name === 'The High Score');
  assert.deepEqual([...tied.winners].sort(), ['Alex Vesper', 'Morgan Vale', 'Riley Quill']);
  assert.ok(model.awards.every(({ subtitle, evidence }) => subtitle && evidence));
  assert.deepEqual(clubScenes(model, SAMPLE_CLUB.name).flatMap((scene) => scene.awards || []), model.awards);
  const personal = personalScenes(model.personal, model.year, model.shared);
  assert.ok(personal.some((scene) => scene.theme === 'book') && personal.some((scene) => scene.theme === 'game'));
  assert.ok(personal.every((scene) => scene.kind !== 'spotlight'));
  assert.equal(personal.at(-1).kind, 'personality');
  assert.equal(personal.at(-1).collection, undefined);
  assert.ok(personal.at(-1).metrics.length && personal.at(-1).commentary);
});

test('personal media activity uses the Sydney date and permits historical logging', () => {
  const beforeNewYear = new Date('2026-12-31T12:59:59Z');
  const newYear = new Date('2026-12-31T13:00:00Z');
  assert.equal(mediaActivityDate('2027-01-01', beforeNewYear), null);
  assert.equal(mediaActivityDate('2027-01-01', newYear), '2027-01-01');
  assert.equal(mediaActivityDate('2012-02-29', newYear), '2012-02-29');
  assert.equal(mediaActivityDate('2026-02-29', newYear), null);
});


test('Log Item only offers to remove the actual active membership', () => {
  const item = { type: 'book', library_id: 'books', lists: ['current', 'unrelated'] };
  const origin = { shelf_id: 'current', library_id: 'second-book-library', section: 'book', sourceCollectionId: 'own' };
  const unrelated = { ...origin, shelf_id: 'unrelated' };
  assert.equal(mediaActivityOriginShelf(item, [unrelated, origin], 'current', 'own', false), origin);
  assert.equal(mediaActivityOriginShelf(item, [origin], 'current', 'own', true), origin);
  assert.equal(mediaActivityOriginShelf(item, [origin], 'current', 'other', true), null);
  assert.equal(mediaActivityOriginShelf(item, [{ ...origin, virtual: true }], 'current', 'own', false), null);
  assert.equal(mediaActivityOriginShelf(item, [{ ...origin, deleted_at: '2026-12-31' }], 'current', 'own', false), null);
  assert.equal(mediaActivityOriginShelf(item, [origin], null, 'own', false), null);
  assert.ok(mediaActivityActions('television').some(([action]) => action === 'rewatched'));
  assert.ok(mediaActivityActions('book').some(([action]) => action === 'reread'));
  assert.ok(mediaActivityActions('game').some(([action]) => action === 'replayed'));
  assert.deepEqual(mediaActivityActions('other'), []);
});

test('the assigned logging shelf lookup reads the saved order independently of dated display', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    const { searchParams } = new URL(url);
    assert.equal(searchParams.get('id'), 'eq.logging-shelf');
    assert.equal(searchParams.get('collection_id'), 'eq.collection');
    assert.equal(searchParams.get('library_id'), 'in.(film-library)');
    assert.ok(searchParams.get('select').split(',').includes('date_order'));
    return Response.json([{ id: 'logging-shelf', name: '2026', is_dated: true, date_order: 'manual' }]);
  });
  const [destination] = await loadCompatibleShelves('collection', ['film-library'], 'fixture', { shelfId: 'logging-shelf' });
  assert.equal(destination.datedItems, true);
  assert.equal(destination.dateOrder, 'manual');
});

test('Log Item invalidates every server-reported library before reloading the loaded libraries', async () => {
  const app = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
  const save = app.slice(app.indexOf('const saveLogItem ='), app.indexOf('const confirmDeleteSelectedMedia ='));
  assert.match(save, /const libraryIds = unique\(\[[\s\S]*?\.\.\.\(result\?\.affected_library_ids \|\| \[\]\)[\s\S]*?\]\);/);
  assert.match(save, /for \(const libraryId of libraryIds\) invalidateLibrary\(libraryId, selectedMediaCollectionId\);[\s\S]*?libraryIds\.filter\(\(id\) => visibleLibraries\.has\(id\)\)\s*\.map\(\(id\) => loadLibrary\(id, \{ collection: selectedMediaCollectionId, fresh: true, select: false \}\)\)/);
});

test('Update 3A calendar preserves approved overlap, Sydney weeks and year boundaries', async () => {
  const { CINEMA_SPOTLIGHTS, SEASONAL_SHELVES } = await import('../src/home-shelf-definitions.js');
  const { scheduledHomeShelves, seasonalWindow, spotlightForDay } = await import('../src/home-shelf-calendar.js');
  const { sydneyCalendarDay } = await import('../src/home-update.js');
  const ids = (day) => scheduledHomeShelves(day).map(({ id }) => id);
  assert.equal(new Set(SEASONAL_SHELVES.map(({ id }) => id)).size, 36);
  assert.equal(new Set(CINEMA_SPOTLIGHTS.map(({ id }) => id)).size, 52);
  assert.deepEqual(ids('2027-04-01').slice(0, 2), ['seasonal-easter', 'seasonal-april-fools']);
  assert.equal(scheduledHomeShelves('2027-04-01')[1].tier, 'major');
  assert.ok(!ids('2027-03-31').includes('seasonal-april-fools'));
  assert.ok(ids('2027-04-07').includes('seasonal-april-fools'));
  assert.ok(!ids('2027-04-08').includes('seasonal-april-fools'));
  assert.equal(ids('2027-12-27')[0], 'seasonal-hanukkah');
  assert.deepEqual(ids('2027-12-28').slice(0, 2), ['seasonal-new-year', 'seasonal-hanukkah']);
  assert.deepEqual(ids('2028-01-01').slice(0, 2), ['seasonal-new-year', 'seasonal-hanukkah']);
  assert.ok(!ids('2028-01-02').includes('seasonal-hanukkah'));
  assert.deepEqual(seasonalWindow('lunar', 2027), ['2027-02-03', '2027-02-09']);
  assert.deepEqual(seasonalWindow('midAutumn', 2027), ['2027-09-12', '2027-09-18']);
  assert.deepEqual(seasonalWindow('rosh', 2027), ['2027-09-29', '2027-10-05']);
  assert.deepEqual(seasonalWindow('oktoberfest', 2027), ['2027-09-15', '2027-09-21']);
  assert.ok(ids('2028-02-29').some((id) => id.startsWith('spotlight-')));
  assert.equal(spotlightForDay('2028-01-01'), spotlightForDay('2027-12-31'));
  assert.equal(spotlightForDay('2027-12-12'), CINEMA_SPOTLIGHTS[51]);
  assert.equal(spotlightForDay('2027-12-13'), CINEMA_SPOTLIGHTS[0]);
  for (const [before, after] of [
    ['2026-12-20T12:59:59Z', '2026-12-20T13:00:00Z'],
    ['2027-06-06T13:59:59Z', '2027-06-06T14:00:00Z'],
  ]) {
    assert.notEqual(spotlightForDay(sydneyCalendarDay(new Date(before))), spotlightForDay(sydneyCalendarDay(new Date(after))));
  }
});

test('seasonal shelves and Cinema Spotlights use selection-rationale subtitles', async () => {
  const { CINEMA_SPOTLIGHTS, SEASONAL_SHELVES } = await import('../src/home-shelf-definitions.js');
  const { scheduledHomeShelves } = await import('../src/home-shelf-calendar.js');
  const byId = (list, id) => list.find((entry) => entry.id === id);

  const newYear = scheduledHomeShelves('2026-12-29').find(({ id }) => id === 'seasonal-new-year');
  assert.equal(newYear.subtitle, 'New Year, New Year’s Eve and New Year’s Day stories · 28 Dec – 1 Jan');
  assert.equal(
    byId(SEASONAL_SHELVES, 'seasonal-christmas-in-july').occasion,
    'Australian Christmas stories, Christmas favourites and Australian film & TV',
  );
  assert.equal(byId(SEASONAL_SHELVES, 'seasonal-women').occasion, 'Curated films celebrating women behind the camera');
  assert.equal(byId(SEASONAL_SHELVES, 'seasonal-star-wars').occasion, 'Curated Star Wars films and series');

  assert.equal(byId(CINEMA_SPOTLIGHTS, 'spotlight-beyond-hollywood').subtitle, 'Cinema Spotlight · Non-US productions, excluding US co-productions');
  assert.equal(byId(CINEMA_SPOTLIGHTS, 'spotlight-page-to-screen').subtitle, 'Cinema Spotlight · Adaptations of books, stories, plays, musicals and memoirs');
  assert.equal(byId(CINEMA_SPOTLIGHTS, 'spotlight-war').subtitle, 'Cinema Spotlight · War, political conflict and military combat');
  assert.equal(byId(CINEMA_SPOTLIGHTS, 'spotlight-summer').subtitle, 'Cinema Spotlight · Adventures and blockbusters for an Australian summer');
  assert.equal(byId(CINEMA_SPOTLIGHTS, 'spotlight-winter').subtitle, 'Cinema Spotlight · Curated comforting cinema for an Australian winter');
  assert.equal(byId(CINEMA_SPOTLIGHTS, 'spotlight-survival').subtitle, 'Cinema Spotlight · Films about stranded characters and survival');

  for (const shelf of SEASONAL_SHELVES) {
    assert.ok(shelf.occasion && shelf.occasion.length >= 20, `${shelf.id} rationale is too short: ${shelf.occasion}`);
  }
  for (const spotlight of CINEMA_SPOTLIGHTS) {
    assert.ok(spotlight.subtitle.startsWith('Cinema Spotlight · '), `${spotlight.id} missing Cinema Spotlight prefix`);
  }
});

test('Christmas in July ranks visible screen works by the three criteria before watchlist ordering', async () => {
  const { CHRISTMAS_IN_JULY } = await import('../src/home-shelf-definitions.js');
  const { matchHomeShelves } = await import('../src/home-shelf-matching.js');
  const row = (id, title, { type = 'film', metadata, christmasMatch = false, watchlisted = false,
    canonicalTitleId, collection = 'peer', rating, owned = false, overrides } = {}) => ({
    id, workKey: type + ':' + id, watchlisted, canonicalTitleId, metadata, christmasMatch, overrides,
    card: { title, type, year: 2020, collection_id: collection, star_rating: rating, owned,
      canonical_title_id: canonicalTitleId },
  });
  const australian = { countries: ['NZ', 'AU'] };
  const rows = [
    row('australian-only', 'A Coastal Road', { metadata: australian, watchlisted: true }),
    row('christmas-only', 'A December Evening', { christmasMatch: true, watchlisted: true }),
    row('australian-tv-copy', 'Summer Stars', { type: 'television', metadata: australian, canonicalTitleId: 'summer',
      collection: 'viewer', rating: 4.5 }),
    row('australian-tv', 'Summer Stars', { type: 'television', christmasMatch: true, canonicalTitleId: 'summer', owned: true }),
    row('australian-film', 'Under the Tree', { metadata: australian, christmasMatch: true, watchlisted: true }),
    row('setting-only', 'Australian-set import', { metadata: { keywords: [{ name: 'Australian outback' }], countries: ['US'] } }),
    row('not-screen', 'Christmas Board Game', { type: 'game', metadata: australian, christmasMatch: true }),
    row('excluded', 'An Excluded Christmas', { christmasMatch: true, overrides: { [CHRISTMAS_IN_JULY.id]: false } }),
  ];
  const [shelf] = matchHomeShelves([CHRISTMAS_IN_JULY], rows, { viewerCollectionId: 'viewer' });
  assert.deepEqual(shelf.items.map(({ id }) => id), ['australian-film', 'australian-tv', 'christmas-only', 'australian-only']);
  assert.equal(shelf.items[1].card.canonical_title_id, 'summer');
  assert.equal(shelf.items[1].viewerStarRating, 4.5);
  assert.equal(shelf.items[2].viewerStarRating, null);
  assert.deepEqual(matchHomeShelves([CHRISTMAS_IN_JULY], rows.slice(-3)), []);
});

test('Home shelf matches deduplicate, preserve ownership, prioritise watchlists and obey editorial exclusions', async () => {
  const { matchHomeShelves } = await import('../src/home-shelf-matching.js');
  const { SEASONAL_SHELVES, CINEMA_SPOTLIGHTS } = await import('../src/home-shelf-definitions.js');
  const spotlight = CINEMA_SPOTLIGHTS[0];
  const comedy = SEASONAL_SHELVES.find(({ id }) => id === 'seasonal-april-fools');
  const lunar = SEASONAL_SHELVES.find(({ id }) => id === 'seasonal-lunar-new-year');
  const row = (id, workKey, title, details = {}) => ({
    id, workKey, watchlisted: details.watchlisted ?? false, overrides: details.overrides,
    card: { title, year: 2000, type: 'film', genres: details.genres ?? ['Comedy'], owned: details.owned, star_rating: details.rating },
    metadata: details.metadata,
  });
  const rows = [
    row('owned', 'film:tmdb:1', 'Z Comedy', { owned: true }),
    row('watch', 'title:alias', 'Z Comedy', { watchlisted: true, rating: 5 }),
    row('other', 'film:tmdb:2', 'A Comedy'),
    row('exclude', 'film:tmdb:3', 'Excluded', { overrides: { [comedy.id]: false } }),
    row('forced', 'film:tmdb:4', 'Manual', { genres: [], overrides: { [comedy.id]: true } }),
  ];
  const matches = matchHomeShelves([comedy, lunar, spotlight], rows);
  assert.deepEqual(matches.map(({ id }) => id), [comedy.id, spotlight.id]);
  assert.deepEqual(matches[0].items.map(({ id }) => id), ['owned', 'other', 'forced']);
  assert.equal(matches[0].items[0].watchlisted, true);
  assert.equal(matches[0].items[0].card.owned, true);
  assert.equal(matches[1].items[0].id, 'watch');
  assert.deepEqual(matchHomeShelves([lunar], [
    row('new-year', 'film:tmdb:5', 'Festival', { genres: [], metadata: { keywords: [{ id: 12, name: 'Chinese New Year' }] } }),
  ])[0].items.map(({ id }) => id), ['new-year']);
  const beyond = CINEMA_SPOTLIGHTS.find(({ id }) => id === 'spotlight-beyond-hollywood');
  const valid = row('outside-us', 'film:tmdb:6', 'International', { metadata: { countries: ['FR'] } });
  const coProduction = row('mixed', 'film:tmdb:7', 'Co-production', { metadata: { countries: ['FR', 'US'] } });
  assert.deepEqual(matchHomeShelves([beyond], [valid, coProduction])[0].items.map(({ id }) => id), ['outside-us']);
});

test('Home starts independent Watchlist reads before the mirrored shelf chain settles', async (t) => {
  const { loadMainWatchlistFromSupabase } = await import('../src/supabase-data.js');
  const seen = [];
  const collections = Promise.withResolvers();
  const profiles = Promise.withResolvers();
  const membership = Promise.withResolvers();
  const controller = new AbortController();
  const reply = (rows) => new Response(JSON.stringify(rows));
  t.mock.method(globalThis, 'fetch', async (input, { signal }) => {
    assert.equal(signal, controller.signal);
    const name = new URL(input).pathname.split('/').pop();
    seen.push(name);
    if (name === 'collections') return collections.promise;
    if (name === 'public_profiles') return profiles.promise;
    if (name === 'libraries') return reply([{ id: 'screen' }]);
    if (name === 'shelves') return reply([{ id: 'shelf', collection_id: 'collection', section: 'screen', name: 'Watchlist' }]);
    if (name === 'shelf_media_items') membership.resolve();
    return reply([]);
  });

  const request = loadMainWatchlistFromSupabase({ accessToken: 'test-token', ownerIds: ['owner'], signal: controller.signal });
  assert.deepEqual(seen, ['collections', 'public_profiles', 'media_reactions', 'media_interest']);
  collections.resolve(reply([{ id: 'collection', owner_id: 'owner', title: 'Owner’s Collection' }]));
  await Promise.race([request, membership.promise, new Promise((resolve) => setImmediate(resolve))]);
  assert.ok(seen.includes('shelf_media_items'), 'membership started while profiles were pending');
  profiles.resolve(reply([{ id: 'owner', display_name: 'Owner' }]));
  const snapshot = await request;
  assert.deepEqual(snapshot.mediaShelves.map(({ shelf_id }) => shelf_id), ['main-priority-watchlist', 'shelf']);
});

test('Home read deduplication respects session, club and administrator preview scope', async (t) => {
  const { readHomeSection, homeAccessDenied } = await import('../src/use-home-section.js');
  const reads = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    reads.push({ url, token: options.headers.Authorization, args: JSON.parse(options.body), signal: options.signal });
    return new Response('[]');
  });
  const args = { target_club_id: 'a', device_preview: false };
  const first = readHomeSection('get_club_activity', args, 'token-a');
  assert.equal(readHomeSection('get_club_activity', args, 'token-a'), first);
  await Promise.all([
    first,
    readHomeSection('get_club_activity', { ...args, target_club_id: 'b' }, 'token-a'),
    readHomeSection('get_club_activity', { ...args, device_preview: true }, 'token-a'),
    readHomeSection('get_club_activity', args, 'token-b'),
  ]);
  assert.equal(reads.length, 4);
  assert.ok(reads.every(({ signal }) => signal instanceof AbortSignal));
  assert.equal(homeAccessDenied({ code: '42501' }), true);
  assert.equal(homeAccessDenied({ status: 503 }), false);
});

test('a stalled Home read times out and a subsequent read can retry', async (t) => {
  const { readHomeSection } = await import('../src/use-home-section.js');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const args = { target_club_id: 'club' };
  let signal;
  const stalled = readHomeSection('get_club_favourites', args, 'timeout-token', (requestSignal) => {
    signal = requestSignal;
    return new Promise(() => {});
  });
  const timedOut = assert.rejects(stalled, /timed out/);
  t.mock.timers.tick(8_000);
  await timedOut;
  assert.equal(signal.aborted, true);
  assert.deepEqual(await readHomeSection('get_club_favourites', args, 'timeout-token', () => []), []);
});

test('Club Home and its navigation put activity and favourites after the visible seasonal shelves and Spotlight', async () => {
  const { clubHomeSections, clubSectionLinks } = await import('../src/club-home.js');
  const shelves = [
    { shelf_id: 'main-priority-watchlist', name: 'The Boys Watchlist' },
    { shelf_id: 'seasonal-new-year', name: 'A New Beginning' },
    { shelf_id: 'seasonal-hanukkah', name: 'Festival of Lights' },
    { shelf_id: 'spotlight-thrillers', name: 'Trust No One' },
    { shelf_id: 'member-first', name: 'Alice Watchlist', clubHomeMember: true },
  ];
  const { insertion, sections } = clubHomeSections(shelves, { activity: true, favourites: true });
  assert.equal(insertion, 4);
  assert.deepEqual(clubSectionLinks(shelves, sections).map(({ label }) => label), [
    'Club Activity', 'Club Favourites', 'Club Watchlists',
  ]);
  assert.deepEqual(clubSectionLinks(shelves, sections).map(({ id }) => id), [
    'club-activity', 'club-favourites', 'shelf-member-first',
  ]);
  assert.deepEqual(clubSectionLinks(shelves, []).map(({ label }) => label), ['Club Watchlists']);
  assert.deepEqual(clubSectionLinks(shelves.slice(0, 4), []).map(({ label }) => label), []);
  assert.deepEqual(clubSectionLinks([shelves[0]], []), []);
  assert.deepEqual(clubSectionLinks([shelves[0]], [sections[0]]).map(({ label }) => label), ['Club Activity']);
  assert.equal(clubHomeSections([shelves[0], shelves[1]], { favourites: true }).insertion, 2);
});

test('Home navigation hands off to the sticky bar without changing its targets or mobile visibility', async () => {
  const [app, navigation, styles] = await Promise.all([
    read('src/App.jsx'), read('src/ClubSectionNavigation.jsx'), read('src/club-home.css'),
  ]);
  const header = app.slice(app.indexOf('<header className="topbar">'), app.indexOf('<main className={cls(collectionLoading'));
  assert.doesNotMatch(header, /CalendarDays|className="today"/);
  assert.match(header, /ref=\{setHomeHeaderSlot\}[\s\S]*className="share-collection-button"/);
  assert.match(app, /showClubSections && clubHome\.navigation \? clubSectionLinks\(visibleShelves, clubSections\) : \[\]/);
  assert.match(app, /sectionLinks.length > 0 && <ClubSectionNavigation links=\{sectionLinks\}/);
  assert.match(navigation, /hero\.getBoundingClientRect\(\)\.bottom <= header\.getBoundingClientRect\(\)\.bottom/);
  assert.match(navigation, /ref=\{heroNav\}[^>]*inert=\{inHeader\}/);
  assert.match(navigation, /ref=\{headerNav\}[^>]*inert=\{!inHeader\}/);
  assert.match(navigation, /aria-label="Return to top" aria-describedby=\{tooltipId\}[\s\S]*role="tooltip"/);
  assert.match(navigation, /prefers-reduced-motion: reduce.*\? 'instant' : 'smooth'/);
  assert.match(styles, /\.club-section-nav\[inert\] \{ visibility: hidden; \}/);
  assert.match(styles, /\.main-watchlist-page \.media-shelf \{ scroll-margin-top: 5rem; \}/);
  assert.match(styles, /@media \(max-width: 760px\), \(hover: none\) and \(pointer: coarse\) \{\s+\.club-section-nav, \.topbar-home-nav \{ display: none; \}/);
});

test('Christmas ornament centres independently of the sticky navigation and the controls fade with motion enabled', async () => {
  const [christmas, navigation] = await Promise.all([read('src/christmas.css'), read('src/club-home.css')]);
  assert.match(christmas, /\.christmas-room \.topbar:has\(\.club-section-nav-sticky\) \.christmas-top-ornament \{[^}]*position: absolute;[^}]*left: 50%;[^}]*transform: translateX\(-50%\)/);
  assert.match(christmas, /@container home-header \(min-width: \d+px\)[\s\S]*transform: translate\(-50%, -50%\)/);
  assert.match(navigation, /@media \(prefers-reduced-motion: no-preference\) \{\s+\.club-section-nav-sticky:not\(\[inert\]\) \{ animation: club-sticky-nav-in 160ms ease-out; \}/);
});

test('Club favourites use the same weekly rotation and retain members without watchlists', async () => {
  const { rotatedClubMemberIds, rotatedMemberShelfOrder } = await import('../src/home-update.js');
  const ids = ['d', 'b', 'c', 'a'];
  const shelves = ids.filter((id) => id !== 'c').map((id) => ({ sourceOwnerId: id }));
  for (const day of ['2026-12-20', '2026-12-21', '2027-01-04']) {
    const members = rotatedClubMemberIds(ids, day);
    assert.equal(members.length, 4);
    assert.deepEqual(rotatedMemberShelfOrder(shelves, ids, day).map(({ sourceOwnerId }) => sourceOwnerId),
      members.filter((id) => id !== 'c'));
  }
  assert.deepEqual(rotatedClubMemberIds(ids, '2026-12-21'), ['b', 'c', 'd', 'a']);
});

test('Club Activity offers 64 items across eight desktop pages with a visible page counter', async () => {
  const [component, styles, migration] = await Promise.all([
    read('src/ClubHomeSections.jsx'),
    read('src/club-home.css'),
    read('supabase/migrations/20261218060000_club_activity_64_entries.sql'),
  ]);
  assert.match(component, /const ACTIVITY_LIMIT = 64;/);
  assert.match(component, /const ACTIVITY_ROWS = 4;/);
  assert.match(component, /const pageSize = ACTIVITY_ROWS \* \(narrow \? 1 : 2\);/);
  assert.match(component, /groupClubActivity\(rawEntries, \{ limit: ACTIVITY_LIMIT \}\)/);
  assert.match(component, /className="club-activity-page"/);
  assert.match(component, /Page \$\{page \+ 1\} of \$\{lastPage \+ 1\}/);
  assert.match(component, /disabled=\{page === 0\}/);
  assert.match(component, /disabled=\{page >= lastPage\}/);
  assert.match(styles, /\.club-activity-nav \{[^}]*border-right: 1px solid/);
  assert.match(styles, /\.club-activity-page \{/);
  assert.match(migration, /limit 64/);
  assert.doesNotMatch(migration, /limit 50/);
});

test('groupClubActivity groups same member, exact item, and activity day retroactively', async () => {
  const { activityEventDay, groupClubActivity } = await import('../src/club-home.js');
  const amongUs = { id: 'item-among-us', title: 'Among Us', type: 'film', canonical_title_id: 'canon-1' };
  const amongUsCopy = { id: 'item-among-us-copy', title: 'Among Us', type: 'film', canonical_title_id: 'canon-1' };
  const otherItem = { id: 'item-other', title: 'Other Film', type: 'film' };

  const events = [
    // Among Us watch and note by Kit on 30 Dec 2026 (note recorded slightly later)
    {
      id: 'ev-note', actor_id: 'kit', member_name: 'Kit', media: amongUs,
      activity_type: 'note_added', occurred_on: '2026-12-30', recorded_at: '2026-12-30T10:15:00Z', can_clear_date: false,
    },
    {
      id: 'ev-watch', actor_id: 'kit', member_name: 'Kit', media: amongUs,
      activity_type: 'watched', occurred_on: '2026-12-30', recorded_at: '2026-12-30T10:00:00Z', can_clear_date: true,
    },
    // Same title / canonical_title_id, different exact media item id -> separate tile
    {
      id: 'ev-copy', actor_id: 'kit', member_name: 'Kit', media: amongUsCopy,
      activity_type: 'watched', occurred_on: '2026-12-30', recorded_at: '2026-12-30T09:00:00Z', can_clear_date: true,
    },
    // Same item & day, different member -> separate tile
    {
      id: 'ev-other-member', actor_id: 'sam', member_name: 'Sam', media: amongUs,
      activity_type: 'watched', occurred_on: '2026-12-30', recorded_at: '2026-12-30T08:00:00Z', can_clear_date: true,
    },
    // Same member & item, different day -> separate tile
    {
      id: 'ev-prev-day', actor_id: 'kit', member_name: 'Kit', media: amongUs,
      activity_type: 'rewatched', occurred_on: '2026-12-29', recorded_at: '2026-12-29T10:00:00Z', can_clear_date: true,
    },
    // Different item -> separate tile
    {
      id: 'ev-other-item', actor_id: 'kit', member_name: 'Kit', media: otherItem,
      activity_type: 'watched', occurred_on: '2026-12-30', recorded_at: '2026-12-30T07:00:00Z', can_clear_date: true,
    },
  ];

  const grouped = groupClubActivity(events);
  assert.equal(grouped.length, 5);
  assert.equal(grouped[0].id, 'ev-note');
  assert.deepEqual(grouped[0].activity_types, ['watched', 'note_added']);
  assert.equal(grouped[0].open_activity_type, 'note_added');
  assert.deepEqual(grouped[0].events.map((event) => event.id), ['ev-note', 'ev-watch']);
  assert.equal(grouped[1].id, 'ev-copy');
  assert.equal(grouped[2].id, 'ev-other-member');
  assert.equal(grouped[3].id, 'ev-other-item');
  assert.equal(grouped[4].id, 'ev-prev-day');

  // Australia/Sydney fallback for null occurred_on (AEDT is UTC+11 in late December)
  assert.equal(activityEventDay({ occurred_on: null, recorded_at: '2026-12-30T12:00:00Z' }), '2026-12-30');
  assert.equal(activityEventDay({ occurred_on: null, recorded_at: '2026-12-30T14:00:00Z' }), '2026-12-31');

  const mixedNullDate = groupClubActivity([
    {
      id: 'ev-undated-same-day', actor_id: 'kit', member_name: 'Kit', media: amongUs,
      activity_type: 'note_added', occurred_on: null, recorded_at: '2026-12-30T12:00:00Z', can_clear_date: false,
    },
    {
      id: 'ev-dated-same-day', actor_id: 'kit', member_name: 'Kit', media: amongUs,
      activity_type: 'watched', occurred_on: '2026-12-30', recorded_at: '2026-12-30T05:00:00Z', can_clear_date: true,
    },
    {
      id: 'ev-undated-next-day', actor_id: 'kit', member_name: 'Kit', media: amongUs,
      activity_type: 'watched', occurred_on: null, recorded_at: '2026-12-30T14:00:00Z', can_clear_date: true,
    },
  ]);
  assert.equal(mixedNullDate.length, 2);
  assert.equal(mixedNullDate[0].id, 'ev-undated-next-day');
  assert.equal(mixedNullDate[0].day, '2026-12-31');
  assert.equal(mixedNullDate[1].day, '2026-12-30');
  assert.equal(mixedNullDate[1].occurred_on, '2026-12-30');
  assert.deepEqual(mixedNullDate[1].events.map((e) => e.id), ['ev-undated-same-day', 'ev-dated-same-day']);

  // Repeated action types on the same day stay individually preserved in events
  const duplicateActions = groupClubActivity([
    {
      id: 'ev-dup-2', actor_id: 'kit', member_name: 'Kit', media: amongUs,
      activity_type: 'watched', occurred_on: '2026-12-30', recorded_at: '2026-12-30T11:00:00Z', can_clear_date: true,
    },
    {
      id: 'ev-dup-1', actor_id: 'kit', member_name: 'Kit', media: amongUs,
      activity_type: 'watched', occurred_on: '2026-12-30', recorded_at: '2026-12-30T09:00:00Z', can_clear_date: true,
    },
  ]);
  assert.equal(duplicateActions.length, 1);
  assert.deepEqual(duplicateActions[0].activity_types, ['watched']);
  assert.equal(duplicateActions[0].events.length, 2);

  // Limit applies to grouped tiles, not raw events before grouping
  const limited = groupClubActivity([
    {
      id: 'ev-1', actor_id: 'kit', member_name: 'Kit', media: amongUs,
      activity_type: 'watched', occurred_on: '2026-12-30', recorded_at: '2026-12-30T12:00:00Z', can_clear_date: true,
    },
    {
      id: 'ev-2', actor_id: 'kit', member_name: 'Kit', media: amongUs,
      activity_type: 'note_added', occurred_on: '2026-12-30', recorded_at: '2026-12-30T11:00:00Z', can_clear_date: false,
    },
    {
      id: 'ev-3', actor_id: 'kit', member_name: 'Kit', media: otherItem,
      activity_type: 'watched', occurred_on: '2026-12-29', recorded_at: '2026-12-29T11:00:00Z', can_clear_date: true,
    },
  ], { limit: 2 });
  assert.equal(limited.length, 2);
  assert.equal(limited[0].events.length, 2);
  assert.equal(limited[1].id, 'ev-3');

  // Unsorted input is ordered descending by (day, recorded_at, id)
  const unsorted = groupClubActivity([
    {
      id: 'ev-old', actor_id: 'kit', member_name: 'Kit', media: otherItem,
      activity_type: 'watched', occurred_on: '2026-12-28', recorded_at: '2026-12-28T10:00:00Z', can_clear_date: true,
    },
    {
      id: 'ev-new', actor_id: 'kit', member_name: 'Kit', media: amongUs,
      activity_type: 'watched', occurred_on: '2026-12-30', recorded_at: '2026-12-30T10:00:00Z', can_clear_date: true,
    },
  ]);
  assert.deepEqual(unsorted.map((g) => g.id), ['ev-new', 'ev-old']);
});

test('manual Club Activity preview and backfill use identical candidate rules', async () => {
  const readScript = (name) => readFile(new URL('../supabase/manual/' + name, import.meta.url), 'utf8');
  const [preview, backfill] = await Promise.all([
    readScript('preview_kit_activity_2026.sql'), readScript('backfill_kit_activity_2026.sql'),
  ]);
  const candidates = (sql, end) => {
    const start = sql.indexOf('with bounds as (');
    const stop = sql.indexOf(end, start);
    assert.ok(start >= 0 && stop > start);
    return sql.slice(start, stop);
  };
  assert.equal(candidates(preview, '\nselect occurred_on'), candidates(backfill, '\ninsert into public.media_activity_events'));
  assert.doesNotMatch(preview, /^\s*(insert|update|delete|alter|create|drop|truncate)\b/im);
});


test('rating-based Cinema Spotlights source from qualifying members and preserve existing prioritisation', async () => {
  const { matchHomeShelves } = await import('../src/home-shelf-matching.js');
  const { CINEMA_SPOTLIGHTS, SEASONAL_SHELVES } = await import('../src/home-shelf-definitions.js');
  const { CHRISTMAS, presentClubHome } = await import('../src/home-update.js');
  const spotlight = CINEMA_SPOTLIGHTS.find(({ id }) => id === 'spotlight-home-runs');
  const comedy = SEASONAL_SHELVES.find(({ id }) => id === 'seasonal-april-fools');
  const makeRow = (id, collectionId, workKey, title, details = {}) => ({
    id,
    workKey,
    watchlisted: details.watchlisted ?? false,
    christmasMatch: details.christmasMatch ?? false,
    card: {
      collection_id: collectionId,
      title,
      year: details.year ?? 2020,
      type: details.type ?? 'film',
      genres: details.genres ?? ['Comedy'],
      owned: details.owned ?? false,
      poster_url: details.poster_url ?? null,
      star_rating: details.rating ?? null,
      external_ids: details.external_ids,
    },
  });

  // Person A watchlisted & owned (unrated); Person B watched & rated 5 stars; Person C rated 3 stars.
  const rows = [
    makeRow('item-a', 'col-a', 'film:tmdb:100', 'Shared Masterpiece', {
      owned: true, watchlisted: true, christmasMatch: true, rating: null, poster_url: 'a.jpg',
    }),
    makeRow('item-b', 'col-b', 'film:tmdb:100', 'Shared Masterpiece', {
      owned: false, watchlisted: false, christmasMatch: true, rating: 5, poster_url: 'b.jpg',
    }),
    makeRow('item-c', 'col-c', 'film:tmdb:100', 'Shared Masterpiece', {
      owned: false, watchlisted: false, christmasMatch: true, rating: 3, poster_url: 'c.jpg',
    }),
  ];
  const shelves = matchHomeShelves([spotlight, CHRISTMAS, comedy], rows, { viewerCollectionId: 'col-c' });
  assert.deepEqual(shelves.map(({ id }) => id), [spotlight.id, CHRISTMAS.id, comedy.id]);

  // Rating-based Spotlight must source from Person B (5 stars), while non-rating shelves keep Person A (owned + watchlisted).
  assert.equal(shelves[0].items[0].id, 'item-b');
  assert.equal(shelves[0].items[0].card.collection_id, 'col-b');
  assert.equal(shelves[0].items[0].watchlisted, true);
  assert.equal(shelves[0].items[0].viewerStarRating, 3);
  assert.equal(shelves[1].items[0].id, 'item-a');
  assert.equal(shelves[1].items[0].viewerStarRating, 3);
  assert.equal(shelves[2].items[0].id, 'item-a');
  assert.equal(shelves[2].items[0].viewerStarRating, 3);

  const presented = presentClubHome({
    mediaShelves: [{ shelf_id: 'main-priority-watchlist', name: 'Watchlist', virtual: true }],
    media: [],
    collectionOwnerNames: { 'col-a': 'Person A', 'col-b': 'Person B', 'col-c': 'Person C' },
  }, {
    clubName: 'Film Club', memberIds: ['a', 'b', 'c'], day: '2026-12-21',
    featuredShelves: shelves, viewerCollectionId: 'col-c',
  });
  const spotlightItem = presented.media.find((item) => item.database_id === 'item-b');
  const seasonalItem = presented.media.find((item) => item.database_id === 'item-a');
  assert.equal(spotlightItem.seasonalCollectionOwner, 'Person B');
  assert.equal(spotlightItem.seasonalStarRating, 3);
  assert.equal(spotlightItem.seasonalWatchlisted, true);
  assert.equal(seasonalItem.seasonalCollectionOwner, 'Person A');
  assert.equal(seasonalItem.seasonalStarRating, 3);

  // Among multiple qualifying 5-star items, existing owned > watchlisted > poster_url > id prioritisation still holds.
  const multiQualifying = [
    makeRow('a-unrated-owned', 'col-a', 'film:tmdb:200', 'Prioritised Five', { owned: true, watchlisted: true, rating: null }),
    makeRow('b-five-plain', 'col-b', 'film:tmdb:200', 'Prioritised Five', { owned: false, watchlisted: false, rating: 5 }),
    makeRow('d-five-owned', 'col-d', 'film:tmdb:200', 'Prioritised Five', { owned: true, watchlisted: false, rating: 5 }),
    makeRow('e-four-owned', 'col-e', 'film:tmdb:200', 'Prioritised Five', { owned: true, watchlisted: true, rating: 4 }),
  ];
  assert.equal(matchHomeShelves([spotlight], multiQualifying)[0].items[0].id, 'd-five-owned');

  const watchlistTiebreak = [
    makeRow('a-five-poster', 'col-a', 'film:tmdb:201', 'Watchlist Five', { poster_url: 'p.jpg', rating: 5 }),
    makeRow('b-five-watchlisted', 'col-b', 'film:tmdb:201', 'Watchlist Five', { watchlisted: true, rating: 5 }),
  ];
  assert.equal(matchHomeShelves([spotlight], watchlistTiebreak)[0].items[0].id, 'b-five-watchlisted');
});

test('Home Spotlight and Seasonal Shelves display the viewer personal rating independently across members and canonical identities', async () => {
  const { attachViewerRatingsToSeasonalRows, matchHomeShelves } = await import('../src/home-shelf-matching.js');
  const { CINEMA_SPOTLIGHTS, SEASONAL_SHELVES } = await import('../src/home-shelf-definitions.js');
  const { CHRISTMAS, presentClubHome } = await import('../src/home-update.js');
  const spotlight = CINEMA_SPOTLIGHTS.find(({ id }) => id === 'spotlight-home-runs');
  const comedy = SEASONAL_SHELVES.find(({ id }) => id === 'seasonal-april-fools');
  const row = (id, collectionId, workKey, title, details = {}) => ({
    id,
    workKey,
    watchlisted: details.watchlisted ?? false,
    christmasMatch: true,
    card: {
      collection_id: collectionId,
      title,
      year: details.year ?? 1999,
      type: 'film',
      genres: ['Comedy'],
      owned: details.owned ?? false,
      star_rating: details.rating ?? null,
      external_ids: details.external_ids,
    },
  });
  const catalogue = [
    row('a-watch', 'col-a', 'film:tmdb:603', 'The Matrix', { watchlisted: true, owned: true, rating: null }),
    row('b-five', 'col-b', 'film:tmdb:603', 'The Matrix', { owned: true, rating: 5 }),
    row('c-three', 'col-c', 'film:tmdb:603', 'The Matrix', { rating: 3 }),
    row('d-five', 'col-d', 'film:tmdb:603', 'The Matrix', { owned: false, rating: 5 }),
    row('e-unrated', 'col-e', 'film:tmdb:603', 'The Matrix', { watchlisted: true, rating: null }),
    // Canonical edge cases: leading article without TMDB ID, localized TMDB match, conflicting TMDB ID.
    row('b-article', 'col-b', 'film:tmdb:777', 'Grand Illusion', { year: 1937, rating: 5 }),
    row('c-article', 'col-c', 'item:c-article', 'The Grand Illusion', { year: 1937, rating: 4.5 }),
    row('b-frozen', 'col-b', 'film:tmdb:109445', 'Frozen', { year: 2013, rating: 5, external_ids: { tmdb: '109445' } }),
    row('c-frozen-other', 'col-c', 'film:tmdb:200001', 'Frozen', { year: 2013, rating: 2, external_ids: { tmdb: '200001' } }),
    // Viewer E has film:tmdb:888 unrated in their collection plus a separate un-TMDB item of the same title rated 2.
    row('b-unrated-tmdb', 'col-b', 'film:tmdb:888', 'Ambiguous Night', { year: 2005, rating: 5 }),
    row('e-unrated-tmdb', 'col-e', 'film:tmdb:888', 'Ambiguous Night', { year: 2005, rating: null }),
  ];

  const baseSnapshot = {
    mediaShelves: [{ shelf_id: 'main-priority-watchlist', name: 'Watchlist', virtual: true }],
    media: [],
    collectionOwnerNames: {
      'col-a': 'Person A', 'col-b': 'Person B', 'col-c': 'Person C',
      'col-d': 'Person D', 'col-e': 'Person E', 'col-f': 'Person F',
    },
  };
  const viewFor = (viewerCollectionId) => {
    const featuredShelves = matchHomeShelves([spotlight, CHRISTMAS, comedy], catalogue, { viewerCollectionId });
    return presentClubHome(baseSnapshot, {
      clubName: 'Club', memberIds: ['a', 'b', 'c', 'd', 'e', 'f'], day: '2026-12-21',
      featuredShelves, viewerCollectionId,
    });
  };
  const itemOn = (view, shelfId, databaseId) => view.media.find((item) => item.database_id === databaseId && item.lists.includes(shelfId));

  for (const [viewerCol, expectedMatrixRating] of [
    ['col-c', 3],
    ['col-d', 5],
    ['col-e', null],
    ['col-f', null],
    ['col-b', 5],
  ]) {
    const view = viewFor(viewerCol);
    const spot = itemOn(view, spotlight.id, 'b-five');
    const major = itemOn(view, CHRISTMAS.id, 'a-watch');
    const minor = itemOn(view, comedy.id, 'a-watch');
    assert.equal(spot.seasonalCollectionOwner, 'Person B');
    assert.equal(spot.seasonalStarRating, expectedMatrixRating);
    assert.equal(major.seasonalStarRating, expectedMatrixRating);
    assert.equal(minor.seasonalStarRating, expectedMatrixRating);
  }

  const viewC = viewFor('col-c');
  assert.equal(itemOn(viewC, spotlight.id, 'b-article').seasonalStarRating, 4.5);
  assert.equal(itemOn(viewC, spotlight.id, 'b-frozen').seasonalStarRating, null);
  const viewE = viewFor('col-e');
  assert.equal(itemOn(viewE, spotlight.id, 'b-unrated-tmdb').seasonalStarRating, null);

  // Standalone get_christmas_shelf fallback attaches viewer personal ratings without leaking source ratings.
  const christmasRows = [
    { id: 'x1', watchlisted: true, card: { collection_id: 'col-b', title: 'Grand Illusion', type: 'film', year: 1937, star_rating: 5, external_ids: { tmdb: '777' } } },
    { id: 'x2', watchlisted: false, card: { collection_id: 'col-b', title: 'Frozen', type: 'film', year: 2013, star_rating: 5, external_ids: { tmdb: '109445' } } },
    { id: 'x3', watchlisted: false, card: { collection_id: 'col-b', title: 'The Matrix', type: 'film', year: 1999, star_rating: 5 } },
    { id: 'x4', watchlisted: false, card: { collection_id: 'col-c', title: 'Own Christmas', type: 'film', year: 2001, star_rating: 3.5 } },
  ];
  const viewerItems = [
    { id: 'vc1', type: 'film', title: 'Different Title', year: 1937, star_rating: 4, external_ids: { tmdb: { movie: 777 } } },
    { id: 'vc2', type: 'film', title: 'Frozen', year: 2013, star_rating: 2, external_ids: { tmdb: 'movie:200001' } },
    { id: 'vc3', type: 'film', title: 'Matrix', year: 1999, star_rating: 4.5 },
  ];
  const annotated = attachViewerRatingsToSeasonalRows(christmasRows, viewerItems, 'col-c');
  assert.deepEqual(annotated.map((entry) => entry.viewerStarRating), [4, null, 4.5, 3.5]);
  assert.deepEqual(attachViewerRatingsToSeasonalRows(christmasRows, viewerItems, null).map((entry) => entry.viewerStarRating), [null, null, null, null]);
});

test('Home seasonal ratings preserve ordinary Watchlists, reactions, interest and UI card wiring', async () => {
  const { presentClubHome } = await import('../src/home-update.js');
  const { loadViewerScreenRatings } = await import('../src/supabase-data.js');

  // Ordinary mirrored Watchlist item keeps its owner rating even when the same database_id also appears on a seasonal shelf.
  const personAWatchlistItem = {
    database_id: 'item-a', item_id: 'item-a', collection_id: 'col-a',
    title: 'Shared Film', type: 'film', year: 2010, star_rating: 2,
    lists: ['shelf-a'], list_positions: { 'shelf-a': 10 },
    likes: [{ id: 'u-b', display_name: 'Person B' }],
    priorities: [{ id: 'u-a', display_name: 'Person A' }],
    watchDemand: [{ id: 'u-a', display_name: 'Person A' }, { id: 'u-c', display_name: 'Person C' }],
    watchlistedBy: [{ id: 'u-a', display_name: 'Person A' }],
    demandCount: 2,
  };
  const snapshot = {
    mediaShelves: [
      { shelf_id: 'main-priority-watchlist', name: 'Watchlist', virtual: true },
      { shelf_id: 'shelf-a', name: 'Watchlist', sourceOwnerId: 'a', sourceOwnerName: 'Person A', ownerName: 'Person A' },
    ],
    media: [personAWatchlistItem],
    collectionOwnerNames: { 'col-a': 'Person A', 'col-b': 'Person B' },
    reactionsByWork: {
      'film|shared film|2010': {
        like: [{ id: 'u-b', display_name: 'Person B' }],
        priority: [{ id: 'u-a', display_name: 'Person A' }],
      },
      'film|unwatchlisted five|2012': {
        like: [{ id: 'u-c', display_name: 'Person C' }],
        priority: [],
      },
    },
  };
  const home = presentClubHome(snapshot, {
    clubName: 'Club', memberIds: ['a', 'b', 'c'], day: '2026-12-21', viewerCollectionId: 'col-c',
    featuredShelves: [
      {
        id: 'seasonal-april-fools', title: 'Comedy', subtitle: 'Sub', colour: '#fff', motif: '*',
        items: [{ id: 'item-a', watchlisted: true, viewerStarRating: 4, card: personAWatchlistItem }],
      },
      {
        id: 'spotlight-home-runs', title: 'Home Runs', subtitle: 'Sub', colour: '#fff', motif: '*',
        items: [
          {
            id: 'item-b', watchlisted: true, viewerStarRating: null,
            card: { collection_id: 'col-b', title: 'Shared Film', type: 'film', year: 2010, star_rating: 5 },
          },
          {
            id: 'item-b-only', watchlisted: false, viewerStarRating: 5,
            card: { collection_id: 'col-b', title: 'Unwatchlisted Five', type: 'film', year: 2012, star_rating: 5 },
          },
        ],
      },
    ],
  });
  const sharedA = home.media.find((item) => item.database_id === 'item-a');
  const spotlightB = home.media.find((item) => item.database_id === 'item-b');
  const spotlightOnly = home.media.find((item) => item.database_id === 'item-b-only');
  assert.equal(sharedA.star_rating, 2);
  assert.equal(sharedA.seasonalStarRating, 4);
  assert.equal(spotlightB.seasonalCollectionOwner, 'Person B');
  assert.equal(spotlightB.seasonalStarRating, null);
  assert.deepEqual(spotlightB.likes.map(({ id }) => id), ['u-b']);
  assert.deepEqual(spotlightB.priorities.map(({ id }) => id), ['u-a']);
  assert.equal(spotlightB.demandCount, 2);
  assert.deepEqual(spotlightOnly.likes.map(({ id }) => id), ['u-c']);

  // Optimistic Love toggle keeps reactionsByWork synchronized and rolls back cleanly.
  const toggled = applyReactionToSnapshot(snapshot, spotlightOnly, 'like', false, { id: 'u-c', display_name: 'Person C' });
  assert.deepEqual(toggled.reactionsByWork['film|unwatchlisted five|2012'].like, []);
  const restored = applyReactionToSnapshot(toggled, spotlightOnly, 'like', true, { id: 'u-c', display_name: 'Person C' });
  assert.deepEqual(restored.reactionsByWork['film|unwatchlisted five|2012'].like.map(({ id }) => id), ['u-c']);

  // loadViewerScreenRatings skips media query when no screen library exists.
  const originalFetch = globalThis.fetch;
  const requestedTables = [];
  globalThis.fetch = async (url) => {
    requestedTables.push(new URL(url).pathname.split('/').pop());
    return new Response('[]');
  };
  try {
    assert.deepEqual(await loadViewerScreenRatings({ collectionId: 'col-c', accessToken: 'tok' }), []);
    assert.deepEqual(requestedTables, ['libraries']);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Desktop, mobile and TV cards all consume seasonalStarRating when seasonal is true.
  const [app, tvRoom] = await Promise.all([read('src/App.jsx'), read('src/tv/TvRoom.jsx')]);
  assert.match(app, /const ratingValue = seasonal \? item\.seasonalStarRating : item\.star_rating;/);
  assert.match(app, /<TvCardRating value=\{ratingValue\} title=\{title\} \/>/);
  assert.match(app, /<StarRating value=\{ratingValue\} editable=\{!readOnly && canRate\}/);
  assert.match(app, /\$\{item\.seasonalStarRating \?\? ''\}/);
  assert.match(app, /if \(mediaSection\(item\) === 'screen'\) setHomeRefresh\(\(current\) => current \+ 1\);/);
  assert.match(tvRoom, /seasonal:\s*entry\.seasonal/);
});

test('canonical titles pure helpers split fields, propagate safely across libraries and preserve entry isolation', async () => {
  const {
    applyPropagatedMediaUpdate,
    buildCanonicalDefaultsPayload,
    buildImportForm,
    collectInvalidatedLibraryIds,
    detailChangesFromFormPayload,
    normalizeCanonicalSearchMatch,
    splitMediaChanges,
  } = await import('../src/canonical-titles.js');

  assert.deepEqual(
    splitMediaChanges({ title: 'Updated', year: 2012, notes: 'My note', owned: true, format: '4K', logged_on: '2026-05-01' }),
    {
      descriptive: { title: 'Updated', year: 2012 },
      entry: { notes: 'My note', owned: true, format: '4K', logged_on: '2026-05-01' },
    },
  );

  const snapshot = {
    collectionId: 'col-1',
    media: [
      {
        database_id: 'item-a', item_id: 'item-a', collection_id: 'col-1', library_id: 'lib-1',
        canonical_title_id: 'title-1', title: 'Old', year: 2010, notes: 'Note A', owned: true,
        format: '4K', platforms: [], lists: ['shelf-1'], list_positions: { 'shelf-1': 1000 }, star_rating: 4.5,
      },
      {
        database_id: 'item-b', item_id: 'item-b', collection_id: 'col-1', library_id: 'lib-2',
        canonical_title_id: 'title-1', title: 'Old', year: 2010, notes: 'Note B', owned: false,
        format: 'DVD', platforms: [], lists: ['shelf-2'], list_positions: { 'shelf-2': 2000 }, star_rating: 3.0,
      },
      {
        database_id: 'item-other-user', item_id: 'item-other-user', collection_id: 'col-2', library_id: 'lib-3',
        canonical_title_id: 'title-1', title: 'Peer Title', year: 2010, notes: 'Peer Note', owned: true,
      },
    ],
  };

  const propagated = applyPropagatedMediaUpdate(snapshot, {
    targetItemId: 'item-a',
    descriptiveChanges: { title: 'New Shared Title' },
    entryChanges: { notes: 'Updated Note A', owned: false },
  });
  assert.equal(propagated.media[0].title, 'New Shared Title');
  assert.equal(propagated.media[0].notes, 'Updated Note A');
  assert.equal(propagated.media[0].owned, false);
  assert.equal(propagated.media[1].title, 'New Shared Title');
  assert.equal(propagated.media[1].notes, 'Note B');
  assert.equal(propagated.media[1].owned, false);
  assert.equal(propagated.media[1].format, 'DVD');
  assert.equal(propagated.media[1].star_rating, 3.0);
  assert.deepEqual(propagated.media[1].lists, ['shelf-2']);
  assert.equal(propagated.media[2].title, 'Peer Title');
  assert.equal(propagated.media[2].notes, 'Peer Note');

  assert.deepEqual(
    collectInvalidatedLibraryIds(snapshot, ['lib-2'], ['item-a', 'item-b'], 'lib-1').sort(),
    ['lib-1', 'lib-2'],
  );

  const match = normalizeCanonicalSearchMatch({
    title_id: 'title-9',
    media_type: 'film',
    defaults: { title: 'Harbour', year: 2012, genres: ['Drama'], alternate_titles: ['Original Harbour'] },
    identities: [{ provider: 'tmdb', work_id: '770010' }],
    viewer_has_version: true,
    viewer_entry_count: 2,
    viewer_details: { title: 'My Harbour' },
  });
  assert.equal(match.source, 'catalogue');
  assert.equal(match.canonical_title_id, 'title-9');
  assert.equal(match.tmdb_id, 770010);
  assert.equal(match.viewer_has_version, true);
  assert.equal(match.viewer_entry_count, 2);

  const inspection = {
    media_type: 'film',
    has_canonical_defaults: true,
    canonical_defaults: { title: 'Canonical', year: 2012, description: 'Global desc', genres: ['Drama'] },
    source_snapshot: { title: 'Source Copy', year: 2012, description: 'Source desc', genres: ['Mystery'] },
    recipient_has_version: true,
    recipient_details: { title: 'Recipient Existing', year: 2012, description: 'Mine', genres: ['Sci-Fi'] },
  };
  const sourceItem = { type: 'film', title: 'Source Copy', notes: 'Secret', owned: true, star_rating: 5, format: '4K', platforms: ['PC'] };
  const keepForm = buildImportForm(sourceItem, inspection, { metadataSource: 'canonical_default', existingVersionAction: 'keep_existing' });
  assert.equal(keepForm.title, 'Recipient Existing');
  assert.equal(keepForm.notes, '');
  assert.equal(keepForm.owned, false);
  assert.equal(keepForm.star_rating, null);
  assert.equal(keepForm.format, '');

  const replaceDefaultForm = buildImportForm(sourceItem, inspection, { metadataSource: 'canonical_default', existingVersionAction: 'replace_existing' });
  assert.equal(replaceDefaultForm.title, 'Canonical');
  assert.equal(replaceDefaultForm.notes, '');

  const replaceSourceForm = buildImportForm(sourceItem, inspection, { metadataSource: 'source_snapshot', existingVersionAction: 'replace_existing' });
  assert.equal(replaceSourceForm.title, 'Source Copy');
  assert.equal(replaceSourceForm.genres, 'Mystery');

  assert.deepEqual(
    detailChangesFromFormPayload({ title: 'A', genres: ['Drama', 'Noir'] }, { title: 'A', genres: ['Drama'] }),
    { genres: ['Drama', 'Noir'] },
  );
  assert.equal(buildCanonicalDefaultsPayload({ title: 'Valid', year: '2012', runtime: '118', genres: 'Drama, Noir', alternate_titles: 'Alt 1\nAlt 2' }).year, 2012);
  assert.equal(buildCanonicalDefaultsPayload({ title: 'Bad year', year: '999' }), null);
});

test('import overrides include only descriptive edits to the chosen metadata source', async () => {
  const { buildImportForm, buildImportOverrides, mediaFormPayload, splitMediaChanges } = await import('../src/canonical-titles.js');
  const source = { title: 'Source Name', type: 'film', year: 2020, genres: ['Drama'], notes: 'Private' };
  const inspection = {
    media_type: 'film',
    has_canonical_defaults: true,
    canonical_defaults: { title: 'Canonical Name', year: 2020, genres: ['Mystery'], runtime: 105 },
    source_snapshot: { title: source.title, year: source.year, genres: source.genres },
  };
  const scenarios = [
    ['canonical_default', 'keep_existing', undefined, {}],
    ['canonical_default', 'keep_existing', { genres: 'Mystery, Comedy', runtime: '' }, { genres: ['Mystery', 'Comedy'], runtime: null }],
    ['source_snapshot', 'replace_existing', { description: 'Edited snapshot' }, { description: 'Edited snapshot' }],
    ['canonical_default', 'keep_existing', { notes: 'My notes' }, {}],
  ];
  for (const [metadataSource, existingVersionAction, edits, expected] of scenarios) {
    const options = { metadataSource, existingVersionAction };
    const recipient = existingVersionAction === 'keep_existing' && edits?.notes
      ? { ...inspection, recipient_has_version: true, recipient_details: { title: 'Personal Name', year: 2020 } }
      : inspection;
    const payload = mediaFormPayload({ ...buildImportForm(source, recipient, options), ...edits });
    const overrides = splitMediaChanges(buildImportOverrides(payload, source, recipient, options));
    assert.deepEqual(overrides.descriptive, expected);
    assert.equal(overrides.entry.notes, edits?.notes ?? null);
  }
});

test('verified collection items use legacy reactions only in explicitly legacy mode', () => {
  const item = { id: 'entry', canonical_title_id: 'verified', type: 'film', title: 'Example', year: 2020 };
  const person = { id: 'peer' };
  const raw = { user_id: person.id, kind: 'like', work_key: 'film|example|2020' };
  const map = (legacyIdentity) => mapSnapshot(
    { id: 'collection' }, [], [item], [], [], [person], [raw], null, [], null, legacyIdentity,
  );
  assert.deepEqual(map(false).media[0].likes, []);
  assert.deepEqual(map(true).media[0].likes, [person]);
});

test('confirmed edits preserve untouched sibling fields and contributed entries', async () => {
  const { applyPropagatedMediaUpdate } = await import('../src/canonical-titles.js');
  const entry = { collection_id: 'collection', canonical_title_id: 'title', title: 'Before' };
  const original = { media: [
    { ...entry, database_id: 'target', description: 'Target version' },
    { ...entry, database_id: 'sibling', description: 'An unresolved difference' },
    { ...entry, database_id: 'contribution', contributorId: 'peer', description: 'Contributor version' },
    { ...entry, database_id: 'unaffected', description: 'Server left this copy alone' },
  ] };
  const updated = applyPropagatedMediaUpdate(original, {
    targetItemId: 'target',
    updatedItem: { title: 'After', description: 'Target version' },
    descriptiveChanges: { title: 'After' },
    affectedItemIds: ['target', 'sibling', 'contribution'],
  });
  assert.equal(updated.media[1].title, 'After');
  assert.equal(updated.media[1].description, 'An unresolved difference');
  assert.equal(updated.media[2], original.media[2]);
  assert.equal(updated.media[3], original.media[3]);
});

test('Shelf Matches records confirmed provider misses and stops on a repeated cursor', async () => {
  const { processShelfMatchBatch } = await import('../supabase/functions/_shared/refresh-shelf-matches-core.js');
  const { readShelfMatchResume, runShelfMatchRefresh, writeShelfMatchResume } = await import('../src/shelf-match-refresh.js');
  const checkedAt = '2026-12-24T12:00:00.000Z';
  const row = { work_key: 'film:tmdb:55', tmdb_id: null, shelf_checked_at: checkedAt };
  const saved = [];
  const result = await processShelfMatchBatch({
    batch: [row], checkedAt, startedAt: checkedAt,
    classifyCandidate: async () => ({ row, kind: 'film', canonicalDefaults: null, staleTmdbId: true }),
    ensureCanonicalTitle: async () => assert.fail('Provider miss cannot register a title'),
    saveLegacyRow: async (entry) => { saved.push(entry); return { error: null }; },
  });
  assert.deepEqual(saved, [row]);
  assert.equal(result.staleTmdbIds, 1);
  assert.equal(result.interrupted, false);
  assert.equal(result.afterKey, row.work_key);

  const scopeKey = 'media-room:shelf-match-refresh:skew:session:club';
  const now = Date.parse(checkedAt) - 125;
  const storage = { getItem: () => null, setItem: () => { throw new Error('Storage full'); } };
  writeShelfMatchResume(scopeKey, { startedAt: checkedAt, checked: 1 }, storage);
  assert.equal(readShelfMatchResume(scopeKey, storage, now)?.checked, 1);
  const retry = await runShelfMatchRefresh({
    scopeKey, clubId: 'club', now: () => now, storage,
    fetchBatch: async () => ({ startedAt: checkedAt, checked: 1, more: true, afterKey: 'same-key' }),
  });
  assert.equal(retry.completed, false);
  assert.match(retry.error, /advance/);
});

test('canonical titles services fall back cleanly on PGRST202 and mergeSectionSnapshot preserves loaded effective details', async () => {
  const { saveMediaItemDetails, searchCanonicalTitles, inspectImportSource, importMediaToShelves } = await import('../src/media-write.js');
  const { loadMediaDetails, loadSectionDetails, mergeSectionSnapshot } = await import('../src/supabase-data.js');
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const parsed = new URL(url);
    calls.push({ path: parsed.pathname, method: init?.method || 'GET', body: init?.body ? JSON.parse(init.body) : null });
    if (parsed.pathname.endsWith('/rpc/save_media_item_details')) {
      return new Response(JSON.stringify({ code: 'PGRST202', message: 'Not found' }), { status: 404 });
    }
    if (parsed.pathname.endsWith('/media_items') && init?.method === 'PATCH') {
      return new Response(JSON.stringify([{ id: 'item-1', library_id: 'lib-1', title: 'Fallback Saved' }]));
    }
    if (parsed.pathname.endsWith('/rpc/load_effective_media_details') || parsed.pathname.endsWith('/rpc/load_effective_section_details')) {
      return new Response(JSON.stringify({ code: 'PGRST202', message: 'Not found' }), { status: 404 });
    }
    if (parsed.pathname.endsWith('/media_items')) {
      return new Response(JSON.stringify([{ id: 'item-1', description: 'Legacy detail' }]));
    }
    return new Response(JSON.stringify([]));
  };
  try {
    const saved = await saveMediaItemDetails('tok', 'item-1', { title: 'Fallback Saved' });
    assert.equal(saved.scope, 'legacy');
    assert.equal(saved.item.title, 'Fallback Saved');

    const detail = await loadMediaDetails({ mediaItemId: 'item-1', accessToken: 'tok' });
    assert.equal(detail.details_loaded, true);
    assert.equal(detail.description, 'Legacy detail');

    const sectionDetails = await loadSectionDetails({ collectionId: 'col-1', section: 'screen', accessToken: 'tok' });
    assert.equal(sectionDetails[0].id, 'item-1');

    await searchCanonicalTitles('tok', ' Harbour ', ['film'], { cataloguePreview: true });
    await inspectImportSource('tok', 'src-1', { shareToken: 'abc', cataloguePreview: true });
    await importMediaToShelves('tok', {
      sourceMediaItemId: 'src-1', destinationCollectionId: 'col-1', destinationLibraryId: 'lib-1',
      shelfIds: ['s-1'], metadataSource: 'canonical_default', existingVersionAction: 'keep_existing', cataloguePreview: true,
    });
    assert.ok(calls.some((c) => c.path.endsWith('/rpc/search_canonical_titles') && c.body.catalogue_preview === true));
    assert.ok(calls.some((c) => c.path.endsWith('/rpc/inspect_import_source') && c.body.share_token === 'abc'));
    assert.ok(calls.some((c) => c.path.endsWith('/rpc/import_media_to_shelves') && c.body.existing_version_action === 'keep_existing'));
  } finally {
    globalThis.fetch = originalFetch;
  }

  const merged = mergeSectionSnapshot(
    { collectionId: 'col-1', loadedLibraries: ['lib-1'], media: [{ database_id: 'item-1', library_id: 'lib-1', description: 'Stale local', details_loaded: true }], mediaShelves: [] },
    { collectionId: 'col-1', loadedLibraries: ['lib-1'], media: [{ database_id: 'item-1', library_id: 'lib-1', description: 'Fresh server', details_loaded: true }], mediaShelves: [] },
  );
  assert.equal(merged.media[0].description, 'Fresh server');
});

test('Phase 2 canonical titles migration, Edge Functions and UI preserve privacy and legacy compatibility', async () => {
  const [migration, enrichDetails, enrichPoster, features, app, css] = await Promise.all([
    read('supabase/migrations/20261220010000_canonical_title_app_integration.sql'),
    read('supabase/functions/enrich-details/index.ts'),
    read('supabase/functions/enrich-poster/index.ts'),
    read('src/feature-releases.js'),
    read('src/App.jsx'),
    read('src/public.css'),
  ]);

  assert.match(migration, /insert into public\.home_feature_flags\(id\)\s+values \('canonical_titles'\)/);
  assert.doesNotMatch(migration, /alter table public\.media_items/i);
  assert.match(migration, /revoke all on all tables in schema media_catalogue from public, anon, authenticated, service_role;/);
  assert.match(migration, /revoke all on all functions in schema media_catalogue from public, anon, authenticated, service_role;/);
  assert.match(migration, /grant execute on function public\.ensure_provider_canonical_title\(public\.media_type, text, text, jsonb, text\) to service_role;/);
  assert.match(migration, /revoke all on function public\.sanitized_collection_library_snapshot\(uuid\) from public, anon, authenticated;/);
  assert.match(migration, /Phase 1 reconciliation derivation is disabled while canonical title application writes are active/);
  assert.match(migration, /internal_sync_context/);
  assert.match(migration, /drop function if exists public\.load_collection_library\(uuid, uuid\);/);
  assert.match(migration, /drop function if exists public\.load_collection_section\(uuid, public\.media_section\);/);

  assert.match(enrichDetails, /ensure_provider_canonical_title/);
  assert.match(enrichDetails, /saveBlankEnrichment/);
  assert.match(enrichDetails, /claim_enrichment_request/);
  assert.match(enrichPoster, /save_media_item_details/);
  assert.match(enrichPoster, /claim_enrichment_request/);

  assert.match(features, /id: 'canonical_titles'/);
  assert.match(app, /canonicalTitlesAvailable = homeFeatures\.enabled\('canonical_titles'\)/);
  assert.match(app, /function CanonicalDefaultsDialog/);
  assert.match(app, /Edit canonical defaults/);
  assert.match(app, /Keep my existing details/);
  assert.match(app, /Replace details across all my entries/);
  assert.match(app, /canonical-dotted-bar/);
  assert.match(css, /\.canonical-dotted-bar\{/);
});
test('Phase 3 canonical star rating propagation matches canonicalTitleId across localised copies with legacy fallback', () => {
  const snapshot = {
    collectionId: 'col-1',
    mainWatchlist: false,
    media: [
      { database_id: 'a', collection_id: 'col-1', type: 'film', title: 'Northern Lantern', year: 2019, canonical_title_id: 'canon-1', star_rating: 3 },
      { database_id: 'b', collection_id: 'col-1', type: 'film', title: 'Die Nordlaterne', year: 2019, canonical_title_id: 'canon-1', star_rating: 2.5 },
      { database_id: 'c', collection_id: 'col-1', type: 'film', title: 'Northern Lantern', year: 2019, canonical_title_id: 'canon-2', star_rating: 4 },
      { database_id: 'd', collection_id: 'col-1', type: 'film', title: 'Northern Lantern', year: 2019, star_rating: 3.5 },
    ],
  };
  const canonicalUpdated = applyMatchingStarRating(snapshot, 'col-1', mediaReactionIdentity(snapshot.media[0]), () => 4.5, 'canon-1');
  assert.equal(canonicalUpdated.media[0].star_rating, 4.5);
  assert.equal(canonicalUpdated.media[1].star_rating, 4.5);
  assert.equal(canonicalUpdated.media[2].star_rating, 4);
  assert.equal(canonicalUpdated.media[3].star_rating, 4.5);

  const legacyUpdated = applyMatchingStarRating(snapshot, 'col-1', mediaReactionIdentity(snapshot.media[0]), () => 5, null);
  assert.equal(legacyUpdated.media[0].star_rating, 5);
  assert.equal(legacyUpdated.media[1].star_rating, 2.5);
  assert.equal(legacyUpdated.media[2].star_rating, 5);
  assert.equal(legacyUpdated.media[3].star_rating, 5);
});

test('Phase 3 watch demand, priority stamps, Main Watchlist interest, and reactions unify canonical titles while leaving Wrapped 2026 legacy items unchanged', () => {
  const owner = { id: 'u1', username: 'owner', display_name: 'Owner' };
  const peer = { id: 'u2', username: 'peer', display_name: 'Peer' };
  const collections = [
    { id: 'c1', owner_id: 'u1', title: "Owner's Collection" },
    { id: 'c2', owner_id: 'u2', title: "Peer's Collection" },
  ];
  const canonItems = [
    { id: 'm1', collection_id: 'c1', type: 'film', title: 'Northern Lantern', year: 2019, canonical_title_id: 'canon-1' },
    { id: 'm2', collection_id: 'c2', type: 'film', title: 'Die Nordlaterne', year: 2019, canonical_title_id: 'canon-1' },
  ];
  const legacyItems = [
    { id: 'l1', collection_id: 'c1', type: 'film', title: 'Northern Lantern', year: 2019 },
    { id: 'l2', collection_id: 'c2', type: 'film', title: 'Die Nordlaterne', year: 2019 },
  ];

  const canonGroups = buildWatchGroupIdentities(canonItems);
  assert.equal(canonGroups.get('m1'), 'canonical:canon-1');
  assert.equal(canonGroups.get('m2'), 'canonical:canon-1');

  const legacyGroups = buildWatchGroupIdentities(legacyItems);
  assert.notEqual(legacyGroups.get('l1'), legacyGroups.get('l2'));

  const canonDemand = buildWatchDemand(canonItems, collections, [], [owner, peer]);
  assert.equal(canonDemand.get('m1').length, 2);
  assert.equal(canonDemand.get('m2').length, 2);

  const legacyDemand = buildWatchDemand(legacyItems, collections, [], [owner, peer]);
  assert.equal(legacyDemand.get('l1').length, 1);
  assert.equal(legacyDemand.get('l2').length, 1);

  assert.equal(canonicalReactionWorkKey(canonItems[0]), 'canonical:canon-1');
  assert.equal(canonicalReactionWorkKey(legacyItems[0]), mediaReactionIdentity(legacyItems[0]));

  const reactions = [{ user_id: 'u2', kind: 'priority', work_key: mediaReactionIdentity(canonItems[1]), title_id: 'canon-1', state: 'active' }];
  const interests = buildPriorityStampInterests(canonItems, reactions);
  assert.ok(interests.some((row) => row.media_item_id === 'm1' && row.user_id === 'u2'));

  const collectionSnapshot = {
    collectionId: 'c1',
    mainWatchlist: false,
    mediaShelves: [{ shelf_id: 's1', showInMainWatchlist: true, deleted_at: null }],
    media: [{ database_id: 'm1', type: 'film', title: 'Northern Lantern', year: 2019, canonical_title_id: 'canon-1', lists: ['s1'] }],
  };
  const mainWatchlist = {
    mainWatchlist: true,
    media: [{ database_id: 'm2', type: 'film', title: 'Die Nordlaterne', year: 2019, canonical_title_id: 'canon-1', watchDemand: [owner, peer], watchlistedBy: [owner, peer], priorities: [peer], demandCount: 2 }],
  };
  const enriched = applyMainWatchlistInterest(collectionSnapshot, mainWatchlist);
  assert.equal(enriched.media[0].demandCount, 2);
  assert.equal(enriched.media[0].watchDemand.length, 2);

  const reacted = applyReactionToSnapshot({
    reactionsByWork: {},
    media: [
      { database_id: 'm1', type: 'film', title: 'Northern Lantern', year: 2019, canonical_title_id: 'canon-1', likes: [], priorities: [] },
      { database_id: 'm2', type: 'film', title: 'Die Nordlaterne', year: 2019, canonical_title_id: 'canon-1', likes: [], priorities: [] },
    ],
  }, { database_id: 'm1', type: 'film', title: 'Northern Lantern', year: 2019, canonical_title_id: 'canon-1' }, 'priority', true, peer);
  assert.equal(reacted.media[1].priorities.length, 1);
  assert.equal(reacted.reactionsByWork['canonical:canon-1'].priority.length, 1);
});

test('Phase 3 Home shelf matching, seasonal viewer ratings, and Club Home presentation honour canonical_title_id and curated TMDB compatibility', () => {
  const catalogue = [
    {
      id: 'a', workKey: 'film:northern lantern:2019', canonicalTitleId: 'canon-1', watchlisted: true, metadata: { genres: ['Drama'] }, overrides: {},
      card: { collection_id: 'col-peer', type: 'film', title: 'Northern Lantern', year: 2019, owned: false, poster_url: 'https://example.invalid/a.jpg', external_ids: {}, canonical_title_id: 'canon-1' },
    },
    {
      id: 'b', workKey: 'film:die nordlaterne:2019', canonicalTitleId: 'canon-1', watchlisted: false, metadata: { genres: ['Drama'] }, overrides: {},
      card: { collection_id: 'col-me', type: 'film', title: 'Die Nordlaterne', year: 2019, owned: true, star_rating: 4.5, poster_url: 'https://example.invalid/b.jpg', external_ids: {}, canonical_title_id: 'canon-1' },
    },
    {
      id: 'cur', workKey: 'film:tmdb:391713', watchlisted: false, metadata: {}, overrides: {},
      card: { collection_id: 'col-peer', type: 'film', title: 'Lady Bird', year: 2017, owned: false, external_ids: { tmdb: '391713' } },
    },
  ];
  const matched = matchHomeShelves([
    { id: 'spotlight-drama', title: 'Drama', rules: 'g:drama' },
    { id: 'seasonal-women', title: 'Women in Film', rules: '' },
  ], catalogue, { viewerCollectionId: 'col-me' });
  const drama = matched.find((shelf) => shelf.id === 'spotlight-drama');
  assert.equal(drama.items.length, 1);
  assert.equal(drama.items[0].viewerStarRating, 4.5);
  assert.equal(matched.find((shelf) => shelf.id === 'seasonal-women').items.length, 1);

  const seasonalWithRatings = attachViewerRatingsToSeasonalRows(
    [{ id: 'x1', canonicalTitleId: 'canon-1', card: { collection_id: 'col-peer', type: 'film', title: 'Northern Lantern', year: 2019, canonical_title_id: 'canon-1' } }],
    [{ id: 'v1', type: 'film', title: 'Die Nordlaterne', year: 2019, star_rating: 4.0, canonical_title_id: 'canon-1' }],
    'col-me',
  );
  assert.equal(seasonalWithRatings[0].viewerStarRating, 4.0);

  const home = presentClubHome({
    mediaShelves: [{ shelf_id: 'main-priority-watchlist', name: 'Watchlist', virtual: true }],
    media: [{ database_id: 'm1', type: 'film', title: 'Northern Lantern', year: 2019, canonical_title_id: 'canon-1', likes: [{ id: 'u2', display_name: 'Peer' }], priorities: [] }],
    reactionsByWork: { 'canonical:canon-1': { like: [{ id: 'u2', display_name: 'Peer' }], priority: [] } },
    collectionOwnerNames: { 'col-me': 'Owner' },
  }, {
    clubName: 'Film Club',
    memberIds: ['u1'],
    day: '2026-12-24',
    featuredShelves: [{
      id: 'seasonal-christmas', title: 'Home for Christmas', subtitle: 'Festive',
      items: [{ id: 'seasonal-copy', canonicalTitleId: 'canon-1', card: { collection_id: 'col-peer', type: 'film', title: 'Die Nordlaterne', year: 2019, canonical_title_id: 'canon-1' } }],
    }],
    viewerCollectionId: 'col-me',
  });
  const seasonalItem = home.media.find((item) => item.database_id === 'seasonal-copy');
  assert.equal(seasonalItem.likes.length, 1);
  assert.equal(seasonalItem.likes[0].id, 'u2');
});

test('Phase 3 SQL migration and seasonal Edge Functions preserve Wrapped invariants, feature gates, and security boundaries', async () => {
  const migration = await read('supabase/migrations/20261221010000_canonical_title_identity_consumers.sql');
  const refreshShelf = await read('supabase/functions/refresh-shelf-matches/index.ts');
  const refreshXmas = await read('supabase/functions/refresh-christmas-metadata/index.ts');
  const features = await read('src/feature-releases.js');
  const supabaseData = await read('src/supabase-data.js');

  assert.match(migration, /values \('canonical_identity', false, false, 'canonical_titles'\)/);
  assert.doesNotMatch(migration, /alter table public\.media_items/i);
  assert.doesNotMatch(migration, /create(?: or replace)? function public\.(media_reaction_work_key|media_social_provider_ids|media_social_match_rank|media_social_item_is_visible|load_wrapped_2026)/i);
  assert.doesNotMatch(migration.replace(/--.*$/gm, ''), /wrapped_history\./i);
  assert.match(migration, /revoke all on all tables in schema media_catalogue from public, anon, authenticated, service_role;/i);
  assert.match(migration, /revoke all on function public\.sync_seasonal_title_metadata\(text, text, boolean, jsonb, timestamptz\) from public, anon, authenticated;/i);
  assert.match(migration, /grant execute on function public\.sync_seasonal_title_metadata\(text, text, boolean, jsonb, timestamptz\) to service_role;/i);
  assert.match(migration, /public\.can_view_media_reaction\(/);
  assert.match(migration, /reconcile_consumer_identities\(\)/);
  assert.match(migration, /cl\.owner_id = actor/);
  assert.match(migration, /ti\.recorded_at desc/);
  assert.match(migration, /k\.title_id/);

  assert.match(refreshShelf, /sync_seasonal_title_metadata/);
  assert.match(await read('supabase/functions/_shared/refresh-shelf-matches-core.js'), /PGRST202/);
  assert.match(refreshXmas, /sync_seasonal_title_metadata/);
  assert.match(await read('supabase/functions/_shared/refresh-christmas-metadata-core.js'), /PGRST202/);
  assert.match(features, /id: 'canonical_identity'[\s\S]*requires: 'canonical_titles'/);
  assert.match(supabaseData, /load_club_main_watchlist_context/);
});

test('Wrapped Archive lives in the signed-in Account menu instead of Home', async () => {
  const app = await read('src/App.jsx');
  const invite = await read('src/WrappedInvite.jsx');
  const features = await read('src/feature-releases.js');
  const wrappedRoom = await read('src/WrappedRoom.jsx');

  assert.doesNotMatch(invite, /WrappedArchiveInvite|data-wrapped-archive/);
  assert.doesNotMatch(app, /WrappedArchiveInvite|onOpenWrappedArchive=\{!homeLoading/);
  assert.match(app, /archiveAvailable = Boolean\(!tv && !sharedMode && selectedMainWatchlistClub && accessToken && archive\.available\)/);
  assert.match(app, /active: openingHome \|\| accountOpen/);
  assert.match(app, /<AccountDialog[\s\S]*?onOpenWrappedArchive=\{archiveAvailable \? \(\) => \{ setAccountOpen\(false\); openWrapped\(true\); \} : null\}/);
  assert.match(app, /\{onOpenWrappedArchive && <Button onClick=\{onOpenWrappedArchive\}>Wrapped Archive<\/Button>\}/);
  assert.match(app, /if \(wrappedArchive\) \{[\s\S]*?document\.querySelector\('\.account-button'\)/);
  assert.match(features, /id: 'wrapped_archive'[\s\S]*from Account\./);
  assert.match(wrappedRoom, /view === 'archive'[\s\S]*?<ArrowLeft size=\{17\} \/> Back<\/button>/);
});

test('Provisional fallback, verified-only canonical_title_id, audited relink migration, and Shelf Matches backfill preserve security invariants', async () => {
  const migration = await read('supabase/migrations/20261224010000_canonical_title_provisional_and_relink.sql');
  const refreshShelf = await read('supabase/functions/refresh-shelf-matches/index.ts');
  const app = await read('src/App.jsx');

  assert.doesNotMatch(migration, /alter table public\.media_items/i);
  assert.doesNotMatch(migration.replace(/--.*$/gm, ''), /wrapped_history\./i);
  assert.match(migration, /'relink'/);
  assert.match(migration, /reviewed_links_title_id_idx/);
  assert.match(migration, /title_identities_title_media_type_idx/);
  assert.match(migration, /user_media_titles_title_id_idx/);
  assert.match(migration, /version_history_title_id_idx/);
  assert.match(migration, /media_catalogue\.is_verified_title\(verified_title_id\)/);
  assert.match(migration, /revoke all on all functions in schema media_catalogue from public, anon, authenticated, service_role;/i);
  assert.match(migration, /revoke all on function public\.load_media_social\(uuid, boolean\) from public, anon;/i);
  assert.match(migration, /grant execute on function public\.load_media_social\(uuid, boolean\) to authenticated;/i);
  assert.match(migration, /revoke all on function public\.relink_provider_provisional_items\(public\.media_type, text, text, uuid, text, text\) from public, anon, authenticated;/i);
  assert.match(migration, /grant execute on function public\.relink_provider_provisional_items\(public\.media_type, text, text, uuid, text, text\) to service_role;/i);
  assert.match(migration, /relink_reviewed_provisional_items/);

  assert.match(refreshShelf, /credits,' \+ tmdbShelfResponse/);
  assert.match(refreshShelf, /ensure_provider_canonical_title/);
  assert.match(refreshShelf, /relink_provider_provisional_items/);
  assert.match(refreshShelf, /sync_seasonal_title_metadata/);
  assert.match(app, /canonicalTitlesAvailable && \(section === 'book' \|\| section === 'game'\)/);
});

test('processShelfMatchBatch checkpoints rows only after canonical RPCs succeed and keeps failed rows retryable', async () => {
  const startedAt = '2026-12-24T12:00:00.000Z';
  const checkedAt = '2026-12-24T12:01:00.000Z';
  const batch = [
    { work_key: 'title:aaa', kind: 'film', tmdb_id: null, title: 'Harbour Beacon', year: 2022 },
    { work_key: 'title:bbb', kind: 'film', tmdb_id: null, title: 'Retry Lantern', year: 2021 },
  ];
  const saved = new Set();
  const relinkCalls = [];
  const seasonalCalls = [];
  let failSyncOnce = true;

  const classifyCandidate = async (item) => ({
    kind: item.kind,
    row: {
      work_key: item.work_key,
      tmdb_id: item.work_key === 'title:aaa' ? '991230' : '991224',
      christmas_match: true,
      shelf_metadata: { genres: ['Drama'] },
      shelf_checked_at: checkedAt,
      checked_at: checkedAt,
    },
    canonicalDefaults: { title: item.title, year: item.year },
  });

  const first = await processShelfMatchBatch({
    batch,
    clubId: 'club-1',
    actorId: 'admin-1',
    checkedAt,
    startedAt,
    classifyCandidate,
    ensureCanonicalTitle: async ({ provider_work_id }) => ({
      data: { title_id: provider_work_id === '991230' ? 'title-1' : 'title-2', created: true },
      error: null,
    }),
    relinkProvisionalItems: async (params) => {
      relinkCalls.push(params);
      return { data: { relinked_items: 1 }, error: null };
    },
    syncSeasonalTitle: async (params) => {
      seasonalCalls.push(params);
      if (params.target_tmdb_id === '991224' && failSyncOnce) {
        failSyncOnce = false;
        return { error: { message: 'transient rpc failure' } };
      }
      return { error: null };
    },
    saveLegacyRow: async (row) => {
      saved.add(row.work_key);
      return { error: null };
    },
  });

  assert.equal(first.checked, 1);
  assert.equal(first.failed, 1);
  assert.equal(first.interrupted, true);
  assert.equal(first.more, true);
  assert.equal(first.failureStage, 'seasonal_sync_failed');
  assert.equal(first.afterKey, null);
  assert.deepEqual([...saved], ['title:aaa']);
  assert.equal(relinkCalls[0].target_club_id, 'club-1');
  assert.equal(relinkCalls[0].acting_user_id, 'admin-1');
  assert.equal(seasonalCalls[0].target_work_key, 'canonical:title-1');

  // Resume skips already-checkpointed rows (title:aaa) and retries only title:bbb.
  const retryBatch = batch.filter((entry) => !saved.has(entry.work_key));
  const second = await processShelfMatchBatch({
    batch: retryBatch,
    clubId: 'club-1',
    actorId: 'admin-1',
    checkedAt: '2026-12-24T12:02:00.000Z',
    startedAt,
    classifyCandidate,
    ensureCanonicalTitle: async () => ({ data: { title_id: 'title-2', created: false }, error: null }),
    relinkProvisionalItems: async () => ({ data: { relinked_items: 0 }, error: null }),
    syncSeasonalTitle: async () => ({ error: null }),
    saveLegacyRow: async (row) => {
      saved.add(row.work_key);
      return { error: null };
    },
  });

  assert.equal(second.checked, 1);
  assert.equal(second.failed, 0);
  assert.equal(second.interrupted, false);
  assert.equal(second.more, false);
  assert.equal(second.afterKey, 'title:bbb');
  assert.deepEqual([...saved].sort(), ['title:aaa', 'title:bbb']);

  // Default canonical rollout mode MUST fail visibly on PGRST202 for any required canonical RPC
  // and leave the row uncheckpointed and retryable.
  for (const [label, overrides, expectedStage] of [
    [
      'missing ensure_provider_canonical_title',
      { ensureCanonicalTitle: async () => ({ data: null, error: { code: 'PGRST202', message: 'missing ensure rpc' } }) },
      'ensure_canonical_failed',
    ],
    [
      'missing relink_provider_provisional_items',
      { relinkProvisionalItems: async () => ({ data: null, error: { code: 'PGRST202', message: 'missing relink rpc' } }) },
      'relink_failed',
    ],
    [
      'missing sync_seasonal_title_metadata',
      { syncSeasonalTitle: async () => ({ error: { code: 'PGRST202', message: 'missing seasonal rpc' } }) },
      'seasonal_sync_failed',
    ],
  ]) {
    const missingSaved = [];
    const missingRes = await processShelfMatchBatch({
      batch: [batch[0]],
      clubId: 'club-1',
      actorId: 'admin-1',
      checkedAt,
      startedAt,
      classifyCandidate,
      ensureCanonicalTitle: async () => ({ data: { title_id: 'title-1', created: false }, error: null }),
      relinkProvisionalItems: async () => ({ data: { relinked_items: 0 }, error: null }),
      syncSeasonalTitle: async () => ({ error: null }),
      saveLegacyRow: async (row) => {
        missingSaved.push(row.work_key);
        return { error: null };
      },
      ...overrides,
    });
    assert.equal(missingRes.checked, 0, label);
    assert.equal(missingRes.failed, 1, label);
    assert.equal(missingRes.interrupted, true, label);
    assert.equal(missingRes.more, true, label);
    assert.equal(missingRes.failureStage, expectedStage, label);
    assert.equal(missingRes.afterKey, null, label);
    assert.equal(missingRes.legacyCompatibility, false, label);
    assert.deepEqual(missingSaved, [], label);
    assert.deepEqual(missingRes.failedWorkKeys, ['title:aaa'], label);
  }

  // Partial batch success when row 2 hits PGRST202: row 1 checkpoints once; retry skips row 1 and completes row 2 without duplicate relinks.
  const partialSaved = new Set();
  const partialRelinkCounts = new Map();
  let missingSecondSync = true;
  const partialFirst = await processShelfMatchBatch({
    batch,
    clubId: 'club-1',
    actorId: 'admin-1',
    checkedAt,
    startedAt,
    classifyCandidate,
    ensureCanonicalTitle: async ({ provider_work_id }) => ({
      data: { title_id: provider_work_id === '991230' ? 'title-1' : 'title-2', created: false },
      error: null,
    }),
    relinkProvisionalItems: async ({ target_work_key }) => {
      partialRelinkCounts.set(target_work_key, (partialRelinkCounts.get(target_work_key) || 0) + 1);
      return { data: { relinked_items: partialRelinkCounts.get(target_work_key) === 1 ? 1 : 0 }, error: null };
    },
    syncSeasonalTitle: async ({ target_tmdb_id }) => {
      if (target_tmdb_id === '991224' && missingSecondSync) {
        missingSecondSync = false;
        return { error: { code: 'PGRST202', message: 'missing seasonal rpc' } };
      }
      return { error: null };
    },
    saveLegacyRow: async (row) => {
      partialSaved.add(row.work_key);
      return { error: null };
    },
  });
  assert.equal(partialFirst.checked, 1);
  assert.equal(partialFirst.failed, 1);
  assert.equal(partialFirst.interrupted, true);
  assert.equal(partialFirst.failureStage, 'seasonal_sync_failed');
  assert.equal(partialFirst.afterKey, null);
  assert.deepEqual([...partialSaved], ['title:aaa']);

  const partialRetry = await processShelfMatchBatch({
    batch: batch.filter((entry) => !partialSaved.has(entry.work_key)),
    clubId: 'club-1',
    actorId: 'admin-1',
    checkedAt: '2026-12-24T12:03:00.000Z',
    startedAt,
    classifyCandidate,
    ensureCanonicalTitle: async () => ({ data: { title_id: 'title-2', created: false }, error: null }),
    relinkProvisionalItems: async ({ target_work_key }) => {
      partialRelinkCounts.set(target_work_key, (partialRelinkCounts.get(target_work_key) || 0) + 1);
      return { data: { relinked_items: 0 }, error: null };
    },
    syncSeasonalTitle: async () => ({ error: null }),
    saveLegacyRow: async (row) => {
      partialSaved.add(row.work_key);
      return { error: null };
    },
  });
  assert.equal(partialRetry.checked, 1);
  assert.equal(partialRetry.failed, 0);
  assert.equal(partialRetry.relinked, 0);
  assert.equal(partialRetry.interrupted, false);
  assert.equal(partialRelinkCounts.get('title:aaa'), 1);
  assert.deepEqual([...partialSaved].sort(), ['title:aaa', 'title:bbb']);

  // Explicit legacy-only mode (pre-canonical DB confirmed via home_feature_flags) saves legacy metadata when all canonical RPCs return PGRST202.
  const legacySaved = [];
  const compat = await processShelfMatchBatch({
    batch: [batch[0]],
    clubId: 'club-1',
    actorId: 'admin-1',
    checkedAt,
    startedAt,
    allowLegacyOnly: true,
    classifyCandidate,
    ensureCanonicalTitle: async () => ({ data: null, error: { code: 'PGRST202', message: 'missing rpc' } }),
    relinkProvisionalItems: async () => ({ data: null, error: { code: 'PGRST202', message: 'missing rpc' } }),
    syncSeasonalTitle: async () => ({ error: { code: 'PGRST202', message: 'missing rpc' } }),
    saveLegacyRow: async (row) => {
      legacySaved.push(row.work_key);
      return { error: null };
    },
  });
  assert.equal(compat.checked, 1);
  assert.equal(compat.failed, 0);
  assert.equal(compat.legacyCompatibility, true);
  assert.deepEqual(legacySaved, ['title:aaa']);

  // Even when allowLegacyOnly is passed, a half-deployed canonical rollout (ensure succeeds, relink/sync PGRST202) MUST still fail visibly.
  const partialLegacySaved = [];
  const partialLegacy = await processShelfMatchBatch({
    batch: [batch[0]],
    clubId: 'club-1',
    actorId: 'admin-1',
    checkedAt,
    startedAt,
    allowLegacyOnly: true,
    classifyCandidate,
    ensureCanonicalTitle: async () => ({ data: { title_id: 'title-1', created: false }, error: null }),
    relinkProvisionalItems: async () => ({ data: null, error: { code: 'PGRST202', message: 'missing 8-arg relink' } }),
    syncSeasonalTitle: async () => ({ error: null }),
    saveLegacyRow: async (row) => {
      partialLegacySaved.push(row.work_key);
      return { error: null };
    },
  });
  assert.equal(partialLegacy.checked, 0);
  assert.equal(partialLegacy.failed, 1);
  assert.equal(partialLegacy.failureStage, 'relink_failed');
  assert.deepEqual(partialLegacySaved, []);

  // TMDB classification rejection leaves remaining entries uncheckpointed and reports tmdb_unavailable.
  const tmdbFail = await processShelfMatchBatch({
    batch,
    clubId: 'club-1',
    actorId: 'admin-1',
    checkedAt,
    startedAt,
    classifyCandidate: async (item) => {
      if (item.work_key === 'title:bbb') throw new Error('TMDB 503');
      return classifyCandidate(item);
    },
    ensureCanonicalTitle: async () => ({ data: { title_id: 'title-1', created: false }, error: null }),
    relinkProvisionalItems: async () => ({ data: { relinked_items: 0 }, error: null }),
    syncSeasonalTitle: async () => ({ error: null }),
    saveLegacyRow: async () => ({ error: null }),
  });
  assert.equal(tmdbFail.checked, 1);
  assert.equal(tmdbFail.failed, 1);
  assert.equal(tmdbFail.interrupted, true);
  assert.equal(tmdbFail.failureStage, 'tmdb_unavailable');
  assert.equal(tmdbFail.afterKey, null);
});

test('resolveCanonicalSyncMode and processChristmasMetadataBatch report missing canonical RPCs on canonical rollouts and preserve explicit legacy-only mode', async () => {
  assert.deepEqual(resolveCanonicalSyncMode([{ id: 'canonical_titles' }]), {
    allowLegacyOnly: false, canonicalInstalled: true, reason: 'canonical_installed',
  });
  assert.deepEqual(resolveCanonicalSyncMode([{ id: 'canonical_identity' }]), {
    allowLegacyOnly: false, canonicalInstalled: true, reason: 'canonical_installed',
  });
  assert.deepEqual(resolveCanonicalSyncMode([]), {
    allowLegacyOnly: true, canonicalInstalled: false, reason: 'legacy_only',
  });
  assert.deepEqual(resolveCanonicalSyncMode(null, { message: 'db error' }), {
    allowLegacyOnly: false, canonicalInstalled: true, reason: 'flags_unavailable',
  });

  const checkedAt = '2026-12-24T12:00:00.000Z';
  const batch = [
    { work_key: 'film:tmdb:991230', kind: 'film', tmdb_id: '991230', title: 'Harbour Beacon', year: 2022 },
    { work_key: 'television:tmdb:991231', kind: 'television', tmdb_id: '991231', title: 'Winter Harbour', year: 2021 },
  ];
  const classifyCandidate = async (item) => ({
    kind: item.kind,
    row: { work_key: item.work_key, tmdb_id: item.tmdb_id, christmas_match: true, checked_at: checkedAt },
  });

  // Canonical rollout (default): PGRST202 fails the row and leaves it uncheckpointed.
  const canonicalSaved = [];
  const missingRpc = await processChristmasMetadataBatch({
    batch: [batch[0]],
    checkedAt,
    classifyCandidate,
    syncSeasonalTitle: async () => ({ error: { code: 'PGRST202', message: 'missing seasonal rpc' } }),
    saveLegacyRow: async (row) => {
      canonicalSaved.push(row.work_key);
      return { error: null };
    },
  });
  assert.equal(missingRpc.checked, 0);
  assert.equal(missingRpc.failed, 1);
  assert.equal(missingRpc.interrupted, true);
  assert.equal(missingRpc.more, true);
  assert.equal(missingRpc.failureStage, 'seasonal_sync_failed');
  assert.ok(missingRpc.error);
  assert.deepEqual(canonicalSaved, []);

  // Partial success + retry in Christmas Metadata: row 1 saves, row 2 fails PGRST202, retry completes row 2 cleanly.
  const xmasSaved = new Set();
  let failSecond = true;
  const xmasFirst = await processChristmasMetadataBatch({
    batch,
    checkedAt,
    classifyCandidate,
    syncSeasonalTitle: async ({ target_work_key }) => {
      if (target_work_key === 'television:tmdb:991231' && failSecond) {
        failSecond = false;
        return { error: { code: 'PGRST202', message: 'missing seasonal rpc' } };
      }
      return { error: null };
    },
    saveLegacyRow: async (row) => {
      xmasSaved.add(row.work_key);
      return { error: null };
    },
  });
  assert.equal(xmasFirst.checked, 1);
  assert.equal(xmasFirst.failed, 1);
  assert.equal(xmasFirst.seasonalSynced, 1);
  assert.equal(xmasFirst.interrupted, true);
  assert.deepEqual([...xmasSaved], ['film:tmdb:991230']);

  const xmasRetry = await processChristmasMetadataBatch({
    batch: batch.filter((entry) => !xmasSaved.has(entry.work_key)),
    checkedAt,
    classifyCandidate,
    syncSeasonalTitle: async () => ({ error: null }),
    saveLegacyRow: async (row) => {
      xmasSaved.add(row.work_key);
      return { error: null };
    },
  });
  assert.equal(xmasRetry.checked, 1);
  assert.equal(xmasRetry.failed, 0);
  assert.equal(xmasRetry.seasonalSynced, 1);
  assert.equal(xmasRetry.interrupted, false);
  assert.deepEqual([...xmasSaved].sort(), ['film:tmdb:991230', 'television:tmdb:991231']);

  // Explicit legacy-only mode permits PGRST202 while still failing non-PGRST202 errors.
  const xmasLegacySaved = [];
  const xmasLegacy = await processChristmasMetadataBatch({
    batch: [batch[0]],
    checkedAt,
    allowLegacyOnly: true,
    classifyCandidate,
    syncSeasonalTitle: async () => ({ error: { code: 'PGRST202', message: 'missing seasonal rpc' } }),
    saveLegacyRow: async (row) => {
      xmasLegacySaved.push(row.work_key);
      return { error: null };
    },
  });
  assert.equal(xmasLegacy.checked, 1);
  assert.equal(xmasLegacy.failed, 0);
  assert.equal(xmasLegacy.legacyCompatibility, true);
  assert.deepEqual(xmasLegacySaved, ['film:tmdb:991230']);

  const xmasLegacyHardFail = await processChristmasMetadataBatch({
    batch: [batch[0]],
    checkedAt,
    allowLegacyOnly: true,
    classifyCandidate,
    syncSeasonalTitle: async () => ({ error: { code: '42501', message: 'permission denied' } }),
    saveLegacyRow: async () => ({ error: null }),
  });
  assert.equal(xmasLegacyHardFail.checked, 0);
  assert.equal(xmasLegacyHardFail.failed, 1);
  assert.equal(xmasLegacyHardFail.failureStage, 'seasonal_sync_failed');
});

test('Shelf Matches resume state survives dialog close/reopen, isolates clubs and accounts, ties progress to checkpoints, and clears on completion', async () => {
  const makeStorage = () => {
    const map = new Map();
    return {
      get length() { return map.size; },
      key: (index) => [...map.keys()][index] ?? null,
      getItem: (key) => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => map.set(key, String(value)),
      removeItem: (key) => map.delete(key),
    };
  };
  const makeJwt = (payload) => `hdr.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;

  const storage = makeStorage();
  const tokenAdminA1 = makeJwt({ sub: 'admin-a', session_id: 'sess-1' });
  const tokenAdminA2 = makeJwt({ sub: 'admin-a', session_id: 'sess-2' });
  const tokenAdminB = makeJwt({ sub: 'admin-b', session_id: 'sess-9' });

  const keyA1Club1 = shelfMatchResumeKey({ userId: 'admin-a', accessToken: tokenAdminA1, clubId: 'club-1' });
  const keyA1Club2 = shelfMatchResumeKey({ userId: 'admin-a', accessToken: tokenAdminA1, clubId: 'club-2' });
  const keyA2Club1 = shelfMatchResumeKey({ userId: 'admin-a', accessToken: tokenAdminA2, clubId: 'club-1' });
  const keyBClub1 = shelfMatchResumeKey({ userId: 'admin-b', accessToken: tokenAdminB, clubId: 'club-1' });

  assert.notEqual(keyA1Club1, keyA1Club2);
  assert.notEqual(keyA1Club1, keyA2Club1);
  assert.notEqual(keyA1Club1, keyBClub1);
  assert.equal(shelfMatchResumeKey({ userId: null, accessToken: null, clubId: 'club-1' }), null);

  // 1. Dialog closes after batch 1 completes (16 checkpoints, more: true): resume state persists.
  let dialogOpen = true;
  const calls = [];
  const startedAt = '2026-12-24T10:00:00.000Z';
  const statuses = [];
  const firstRun = await runShelfMatchRefresh({
    scopeKey: keyA1Club1,
    clubId: 'club-1',
    accessToken: tokenAdminA1,
    storage,
    isActive: () => dialogOpen,
    onStatus: (text) => statuses.push(text),
    now: () => Date.parse('2026-12-24T10:05:00.000Z'),
    fetchBatch: async (_token, clubId, position) => {
      calls.push({ clubId, ...position });
      // User closes Account while batch 1 is in flight; batch 1 still saves 16 checkpoints server-side.
      dialogOpen = false;
      return { startedAt, checked: 16, failed: 0, more: true, interrupted: false, afterKey: 'film:tmdb:100' };
    },
  });
  assert.equal(firstRun.completed, false);
  assert.equal(firstRun.cancelled, true);
  assert.equal(firstRun.checked, 16);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].startedAt, undefined);

  // Reopening Account -> Shelf Matches for admin-a / club-1 sees persisted checkpoint count and resume prompt.
  const reopened = readShelfMatchResume(keyA1Club1, storage, Date.parse('2026-12-24T10:06:00.000Z'));
  assert.deepEqual(reopened, { startedAt, checked: 16, error: null });
  assert.equal(
    formatShelfMatchResumeStatus(reopened),
    '16 catalogue entries checked. Select Refresh Shelf Matches to resume.',
  );

  // Switching to club-2 or admin-b or a fresh login session does NOT inherit club-1's resume state.
  assert.equal(readShelfMatchResume(keyA1Club2, storage, Date.parse('2026-12-24T10:06:00.000Z')), null);
  assert.equal(readShelfMatchResume(keyBClub1, storage, Date.parse('2026-12-24T10:06:00.000Z')), null);
  assert.equal(readShelfMatchResume(keyA2Club1, storage, Date.parse('2026-12-24T10:06:00.000Z')), null);

  // 2. Resume after reopen hits an interrupted batch with 2 checkpoints + 3 failures:
  //    progress advances ONLY by the 2 confirmed checkpoints (16 -> 18), never counting failures.
  const resumeStatuses = [];
  const secondRun = await runShelfMatchRefresh({
    scopeKey: keyA1Club1,
    clubId: 'club-1',
    accessToken: tokenAdminA1,
    storage,
    isActive: () => true,
    onStatus: (text) => resumeStatuses.push(text),
    now: () => Date.parse('2026-12-24T10:07:00.000Z'),
    fetchBatch: async (_token, clubId, position) => {
      calls.push({ clubId, ...position });
      return {
        startedAt,
        checked: 2,
        failed: 3,
        more: true,
        interrupted: true,
        failureStage: 'seasonal_sync_failed',
        error: 'Canonical seasonal metadata could not be synced for some entries.',
        afterKey: null,
      };
    },
  });
  assert.equal(calls[1].startedAt, startedAt);
  assert.equal(calls[1].afterKey, null);
  assert.equal(secondRun.completed, false);
  assert.equal(secondRun.checked, 18);
  assert.equal(resumeStatuses[0], '16 catalogue entries checked. Resuming…');
  assert.match(resumeStatuses.at(-1), /^18 catalogue entries checked\. Canonical seasonal metadata could not be synced/);
  assert.deepEqual(readShelfMatchResume(keyA1Club1, storage, Date.parse('2026-12-24T10:08:00.000Z')), {
    startedAt,
    checked: 18,
    error: 'Canonical seasonal metadata could not be synced for some entries.',
  });

  // 3. Final resume completes remaining 3 checkpoints -> clears stored resume state.
  const finalStatuses = [];
  const thirdRun = await runShelfMatchRefresh({
    scopeKey: keyA1Club1,
    clubId: 'club-1',
    accessToken: tokenAdminA1,
    storage,
    isActive: () => true,
    onStatus: (text) => finalStatuses.push(text),
    now: () => Date.parse('2026-12-24T10:09:00.000Z'),
    fetchBatch: async (_token, clubId, position) => {
      calls.push({ clubId, ...position });
      return { startedAt, checked: 3, failed: 0, more: false, interrupted: false, afterKey: 'title:zzz' };
    },
  });
  assert.equal(calls[2].startedAt, startedAt);
  assert.equal(calls[2].afterKey, null);
  assert.equal(thirdRun.completed, true);
  assert.equal(thirdRun.checked, 21);
  assert.equal(finalStatuses.at(-1), '21 catalogue entries checked. Matches are ready.');
  assert.equal(readShelfMatchResume(keyA1Club1, storage, Date.parse('2026-12-24T10:10:00.000Z')), null);

  // 4. Starting again after a completed run begins a fresh pass (startedAt: undefined).
  const freshCalls = [];
  const freshRun = await runShelfMatchRefresh({
    scopeKey: keyA1Club1,
    clubId: 'club-1',
    accessToken: tokenAdminA1,
    storage,
    isActive: () => true,
    now: () => Date.parse('2026-12-24T10:11:00.000Z'),
    fetchBatch: async (_token, clubId, position) => {
      freshCalls.push({ clubId, ...position });
      return { startedAt: '2026-12-24T10:11:00.000Z', checked: 0, failed: 0, more: false, interrupted: false };
    },
  });
  assert.equal(freshCalls[0].startedAt, undefined);
  assert.equal(freshRun.completed, true);
  assert.equal(freshRun.status, 'Shelf matches are up to date.');

  // 5. Sign-out clears all clubs for the signing-out admin without touching another admin,
  //    and blocks an in-flight batch from re-persisting stale state after sign-out.
  writeShelfMatchResume(keyA1Club2, { startedAt, checked: 4, error: null }, storage);
  writeShelfMatchResume(keyBClub1, { startedAt, checked: 7, error: null }, storage);
  let resolveInFlight;
  const inFlightPromise = runShelfMatchRefresh({
    scopeKey: keyA1Club1,
    clubId: 'club-1',
    accessToken: tokenAdminA1,
    storage,
    isActive: () => false,
    now: () => Date.parse('2026-12-24T10:12:00.000Z'),
    fetchBatch: () => new Promise((resolve) => { resolveInFlight = resolve; }),
  });
  clearShelfMatchResumeForUser('admin-a', storage);
  resolveInFlight({ startedAt, checked: 5, failed: 0, more: true, interrupted: false });
  await inFlightPromise;
  assert.equal(readShelfMatchResume(keyA1Club1, storage, Date.parse('2026-12-24T10:13:00.000Z')), null);
  assert.equal(readShelfMatchResume(keyA1Club2, storage, Date.parse('2026-12-24T10:13:00.000Z')), null);
  assert.equal(readShelfMatchResume(keyBClub1, storage, Date.parse('2026-12-24T10:13:00.000Z'))?.checked, 7);

  // 6. Future startedAt or corrupted storage values are discarded cleanly.
  writeShelfMatchResume(keyBClub1, { startedAt: '2099-01-01T00:00:00.000Z', checked: 9, error: null }, storage);
  assert.equal(readShelfMatchResume(keyBClub1, storage, Date.parse('2026-12-24T10:14:00.000Z')), null);
  clearShelfMatchResume(keyBClub1, storage);
});

test('applyMatchingStarRating strictCanonical isolates yearless duplicates, provider conflicts, and director mismatches', () => {
  const snapshot = {
    collectionId: 'col-1',
    mainWatchlist: false,
    media: [
      { database_id: 'y1', collection_id: 'col-1', type: 'film', title: 'Untitled Mystery', year: null, star_rating: null },
      { database_id: 'y2', collection_id: 'col-1', type: 'film', title: 'Untitled Mystery', year: null, star_rating: 2 },
      { database_id: 'p1', collection_id: 'col-1', type: 'film', title: 'Twin Film', year: 2021, external_ids: { tmdb: '101' }, star_rating: 3 },
      { database_id: 'p2', collection_id: 'col-1', type: 'film', title: 'Twin Film', year: 2021, external_ids: { tmdb: '102' }, star_rating: 1.5 },
      { database_id: 'd1', collection_id: 'col-1', type: 'film', title: 'Same Name', year: 2020, director: 'Dir A', star_rating: 4 },
      { database_id: 'd2', collection_id: 'col-1', type: 'film', title: 'Same Name', year: 2020, director: 'Dir B', star_rating: 2.5 },
      { database_id: 'd3', collection_id: 'col-1', type: 'film', title: 'Same Name', year: 2020, director: 'Dir A', star_rating: null },
      { database_id: 'v1', collection_id: 'col-1', type: 'film', title: 'Same Name', year: 2020, canonical_title_id: 'canon-1', star_rating: 1 },
    ],
  };

  const yearless = applyMatchingStarRating(snapshot, 'col-1', mediaReactionIdentity(snapshot.media[0]), () => 5, null, {
    strictCanonical: true, targetItem: snapshot.media[0],
  });
  assert.equal(yearless.media[0].star_rating, 5);
  assert.equal(yearless.media[1].star_rating, 2);

  const conflict = applyMatchingStarRating(snapshot, 'col-1', mediaReactionIdentity(snapshot.media[2]), () => 4.5, null, {
    strictCanonical: true, targetItem: snapshot.media[2],
  });
  assert.equal(conflict.media[2].star_rating, 4.5);
  assert.equal(conflict.media[3].star_rating, 1.5);

  const director = applyMatchingStarRating(snapshot, 'col-1', mediaReactionIdentity(snapshot.media[4]), () => 4.5, null, {
    strictCanonical: true, targetItem: snapshot.media[4],
  });
  assert.equal(director.media[4].star_rating, 4.5);
  assert.equal(director.media[5].star_rating, 2.5);
  assert.equal(director.media[6].star_rating, 4.5);
  assert.equal(director.media[7].star_rating, 1);

  const reconciled = applyMatchingStarRating(snapshot, 'col-1', 'ignored', () => 3.5, null, {
    affectedItemIds: ['d1', 'd3'],
  });
  assert.equal(reconciled.media[4].star_rating, 3.5);
  assert.equal(reconciled.media[5].star_rating, 2.5);
  assert.equal(reconciled.media[6].star_rating, 3.5);
});

test('Hardening migration 20261224020000, attribution migration 20261224030000, and refresh clients uphold relink, scoping, retry, attribution, and security_invoker invariants', async () => {
  const migration = await read('supabase/migrations/20261224020000_canonical_title_relink_refresh_hardening.sql');
  const attributionMigration = await read('supabase/migrations/20261224030000_canonical_relink_actor_attribution.sql');
  const refreshShelf = await read('supabase/functions/refresh-shelf-matches/index.ts');
  const refreshXmas = await read('supabase/functions/refresh-christmas-metadata/index.ts');
  const refreshXmasCore = await read('supabase/functions/_shared/refresh-christmas-metadata-core.js');
  const dialog = await read('src/HomeFeaturesDialog.jsx');
  const refreshRunner = await read('src/shelf-match-refresh.js');
  const appSource = await read('src/App.jsx');
  const agents = await read('AGENTS.md');
  const depsDoc = await read('docs/engineering/canonical-title-dependencies.md');

  assert.doesNotMatch(migration, /alter table public\.media_items/i);
  assert.doesNotMatch(migration.replace(/--.*$/gm, ''), /wrapped_history\./i);
  assert.match(migration, /resolved_fields = array\[\]::text\[\]/);
  assert.doesNotMatch(migration, /resolved_fields\s*=\s*null/i);
  assert.match(migration, /drop function if exists public\.relink_provider_provisional_items\(public\.media_type, text, text, uuid, text, text\);/i);
  assert.match(migration, /revoke all on function public\.relink_provider_provisional_items\(uuid, uuid, public\.media_type, text, text, uuid, text, text\) from public, anon, authenticated;/i);
  assert.match(migration, /grant execute on function public\.relink_provider_provisional_items\(uuid, uuid, public\.media_type, text, text, uuid, text, text\) to service_role;/i);
  assert.match(migration, /m\.deleted_at is null/);
  assert.match(migration, /l\.deleted_at is null/);
  assert.match(migration, /item_matches_canonical_corroboration/);
  assert.match(migration, /provisional_items_can_share_rating/);
  assert.match(migration, /with \(security_invoker = true\)/);
  assert.match(migration, /public_profile_directory/);
  assert.match(migration, /revoke all on all functions in schema media_catalogue from public, anon, authenticated, service_role;/i);

  assert.doesNotMatch(attributionMigration, /alter table public\.media_items/i);
  assert.doesNotMatch(attributionMigration.replace(/--.*$/gm, ''), /wrapped_history\./i);
  assert.doesNotMatch(attributionMigration.replace(/--.*$/gm, ''), /update\s+media_catalogue\.version_history/i);
  assert.match(attributionMigration, /drop function if exists media_catalogue\.relink_reviewed_provisional_items\(uuid\[\]\);/i);
  assert.match(attributionMigration, /acting_user_id uuid default null/i);
  assert.match(attributionMigration, /grp\.user_id, grp\.target_title_id, acting_user_id, 'relink'/);
  assert.match(attributionMigration, /return media_catalogue\.relink_reviewed_provisional_items\(matched_ids, acting_user_id\);/);
  assert.match(attributionMigration, /revoke all on function public\.relink_provider_provisional_items\(uuid, uuid, public\.media_type, text, text, uuid, text, text\) from public, anon, authenticated;/i);
  assert.match(attributionMigration, /grant execute on function public\.relink_provider_provisional_items\(uuid, uuid, public\.media_type, text, text, uuid, text, text\) to service_role;/i);
  assert.match(attributionMigration, /revoke all on all functions in schema media_catalogue from public, anon, authenticated, service_role;/i);

  assert.match(refreshShelf, /processShelfMatchBatch/);
  assert.match(refreshShelf, /resolveCanonicalSyncMode/);
  assert.match(refreshShelf, /client\.auth\.getUser\(\)/);
  assert.match(refreshXmas, /processChristmasMetadataBatch/);
  assert.match(refreshXmas, /resolveCanonicalSyncMode/);
  assert.match(refreshXmasCore, /`\$\{kind\}:tmdb:\$\{row\.tmdb_id\}`/);
  assert.match(dialog, /runShelfMatchRefresh/);
  assert.match(dialog, /shelfMatchResumeKey/);
  assert.match(refreshRunner, /batch\?\.interrupted \|\| failed > 0/);
  assert.match(appSource, /clearShelfMatchResumeForUser\(viewerId\)/);
  assert.match(appSource, /accountId=\{viewerId\}/);
  assert.match(agents, /State-changing or destructive production SQL/);
  assert.doesNotMatch(depsDoc, /load_media_social` dual-write/);
  assert.match(depsDoc, /load_media_social` is read-only/);
});
