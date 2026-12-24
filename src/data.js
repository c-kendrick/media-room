import { loadCollectionFromSupabase, loadMainWatchlistFromSupabase } from './supabase-data.js';
import { libraryDefaults, libraryTypeForMedia } from './library-system.js';

function withStaticLibraries(snapshot) {
  if (snapshot.libraries?.length) return snapshot;
  const libraryId = (type) => `static-${type}`;
  const libraries = ['screen', 'book', 'game'].map((type, index) => ({
    id: libraryId(type),
    collectionId: snapshot.collectionId || 'static',
    name: libraryDefaults(type).label,
    type,
    protected: true,
    position: (index + 1) * 1000,
    singular: libraryDefaults(type).singular,
    plural: libraryDefaults(type).plural,
    creator: libraryDefaults(type).creator,
    deleted_at: null,
  }));
  return {
    ...snapshot,
    collectionId: snapshot.collectionId || 'static',
    libraries,
    selectedLibrary: libraries[0],
    loadedLibraries: libraries.map((library) => library.id),
    loadedSections: ['screen', 'book', 'game'],
    mediaShelves: (snapshot.mediaShelves || []).map((shelf) => ({
      ...shelf,
      library_id: shelf.library_id || libraryId(shelf.section || 'screen'),
    })),
    media: (snapshot.media || []).map((item) => ({
      ...item,
      library_id: item.library_id || libraryId(libraryTypeForMedia(item.type)),
    })),
  };
}

async function loadStaticSnapshot({ fresh = false } = {}) {
  const relative = `${import.meta.env.BASE_URL}media-data.json`;
  const pageBase = document.body.dataset.edition === 'tv' ? new URL('../', window.location.href) : window.location.href;
  const url = new URL(relative, pageBase);
  if (fresh) url.searchParams.set('refresh', Date.now().toString());

  const response = await fetch(url, { cache: fresh ? 'no-store' : 'default' });
  if (!response.ok) throw new Error(`Could not load media-data.json (${response.status}).`);

  return {
    ...withStaticLibraries(await response.json()),
    // Exported snapshots can retain their source storage marker. Runtime
    // behavior must reflect the backend that actually served this response so
    // search and idle prefetch do not issue live-only follow-up requests.
    storage: 'static',
  };
}

function assertSnapshot(data) {
  if (!Array.isArray(data.media) || !Array.isArray(data.mediaShelves)) {
    throw new Error('The media collection does not contain valid shelf data.');
  }
  return data;
}

export async function loadMediaSnapshot({ fresh = false, collectionId, libraryId = null, section = 'screen', accessToken, mainWatchlistOwnerIds, mainWatchlistClubId, preferLibraryRpc = false, cataloguePreview = false, identityEnabled = false, identityPreview = false, signal } = {}) {
  try {
    const supabaseSnapshot = collectionId === 'main-watchlist'
      ? await loadMainWatchlistFromSupabase({ fresh, accessToken, ownerIds: mainWatchlistOwnerIds, clubId: mainWatchlistClubId, cataloguePreview, identityEnabled, identityPreview, signal })
      : await loadCollectionFromSupabase({ fresh, collectionId, libraryId, section, accessToken, preferLibraryRpc, cataloguePreview, identityPreview });
    if (supabaseSnapshot) return assertSnapshot(supabaseSnapshot);
  } catch (error) {
    if (signal?.aborted) throw error;
    // The static export keeps the public site available until the one-time
    // Supabase import has run, and during any temporary Supabase outage.
    console.warn('Falling back to the static Media Room export.', error);
  }

  if (collectionId) throw new Error('That collection is temporarily unavailable. Please try again.');
  return assertSnapshot(await loadStaticSnapshot({ fresh }));
}

