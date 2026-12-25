const DATABASE_NAME = 'media-room-cache';
const STORE_NAME = 'sections';
export const SECTION_CACHE_VERSION = 10;
export const SECTION_CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

const SECTION_TYPES = {
  screen: new Set(['film', 'television']),
  book: new Set(['book']),
  game: new Set(['game']),
};

export function sectionCacheKey({ accountScope = 'public', collectionId, section, scope = 'collection' }) {
  return `media-room:v${SECTION_CACHE_VERSION}:${accountScope}:${scope}:${collectionId}:${section}`;
}

export function libraryCacheKey({ accountScope = 'public', collectionId, libraryId, scope = 'collection' }) {
  return `media-room:v${SECTION_CACHE_VERSION}:${accountScope}:${scope}:${collectionId}:library:${libraryId}`;
}

function cacheKey(options) {
  return options.libraryId ? libraryCacheKey(options) : sectionCacheKey(options);
}

export function canPersistSnapshot(snapshot) {
  return Boolean(snapshot?.storage === 'supabase' && snapshot.collectionId && !snapshot.shared);
}

export function invalidateLibrarySnapshot(snapshot, libraryId) {
  if (!snapshot || !libraryId) return snapshot;
  return {
    ...snapshot,
    loadedLibraries: (snapshot.loadedLibraries || []).filter((loadedLibraryId) => loadedLibraryId !== libraryId),
    detailedLibraries: (snapshot.detailedLibraries || []).filter((loadedLibraryId) => loadedLibraryId !== libraryId),
  };
}

export function sectionSnapshot(snapshot, section) {
  if (!canPersistSnapshot(snapshot) || !SECTION_TYPES[section]) return null;
  const shelfIds = new Set((snapshot.mediaShelves || []).filter((shelf) => shelf.section === section).map((shelf) => shelf.shelf_id));
  return {
    ...snapshot,
    loadedSections: [section],
    detailedSections: [],
    detailedLibraries: [],
    mediaShelves: (snapshot.mediaShelves || []).filter((shelf) => shelf.section === section),
    media: (snapshot.media || []).filter((item) => SECTION_TYPES[section].has(item.type)).map((item) => {
      const { notes, director, description, genres, runtime, details_loaded, ...card } = item;
      return {
        ...card,
        details_loaded: false,
        lists: (card.lists || []).filter((shelfId) => shelfIds.has(shelfId)),
        list_positions: Object.fromEntries(Object.entries(card.list_positions || {}).filter(([shelfId]) => shelfIds.has(shelfId))),
      };
    }),
  };
}

export function librarySnapshot(snapshot, libraryId) {
  if (!canPersistSnapshot(snapshot) || !libraryId) return null;
  const shelfIds = new Set((snapshot.mediaShelves || []).filter((shelf) => shelf.library_id === libraryId).map((shelf) => shelf.shelf_id));
  return {
    ...snapshot,
    selectedLibrary: (snapshot.libraries || []).find((library) => library.id === libraryId) || snapshot.selectedLibrary,
    loadedLibraries: [libraryId],
    detailedSections: [],
    detailedLibraries: [],
    mediaShelves: (snapshot.mediaShelves || []).filter((shelf) => shelf.library_id === libraryId),
    media: (snapshot.media || []).filter((item) => item.library_id === libraryId || item.lists?.some((id) => shelfIds.has(id))).map((item) => {
      const { notes, director, description, genres, runtime, details_loaded, ...card } = item;
      return { ...card, details_loaded: false };
    }),
  };
}

function openDatabase() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, SECTION_CACHE_VERSION);
    request.onupgradeneeded = (event) => {
      const database = request.result;
      const store = database.objectStoreNames.contains(STORE_NAME)
        ? request.transaction.objectStore(STORE_NAME)
        : database.createObjectStore(STORE_NAME, { keyPath: 'key' });
      if (event.oldVersion > 0) store.clear();
      if (!store.indexNames.contains('accountScope')) store.createIndex('accountScope', 'accountScope');
      if (!store.indexNames.contains('collectionId')) store.createIndex('collectionId', 'collectionId');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let pendingCacheWrite = Promise.resolve();

function withStore(mode, operation) {
  const task = pendingCacheWrite.then(() => runStoreOperation(mode, operation));
  if (mode === 'readwrite') pendingCacheWrite = task.catch(() => null);
  return task;
}

async function runStoreOperation(mode, operation) {
  const database = await openDatabase();
  if (!database) return null;
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, mode);
      const store = transaction.objectStore(STORE_NAME);
      let result;
      try { result = operation(store); } catch (error) { reject(error); return; }
      transaction.oncomplete = () => resolve(result?.result ?? result ?? null);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

export async function readCachedSection(options) {
  const key = cacheKey(options);
  const entry = await withStore('readonly', (store) => store.get(key)).catch(() => null);
  if (!entry || entry.version !== SECTION_CACHE_VERSION) return null;
  const age = Date.now() - Number(entry.cachedAt || 0);
  if (age > SECTION_CACHE_MAX_AGE) return null;
  return { snapshot: entry.snapshot, cachedAt: entry.cachedAt, stale: age > 5 * 60 * 1000 };
}

function cacheEntry(options, snapshot) {
  const compact = options.libraryId ? librarySnapshot(snapshot, options.libraryId) : sectionSnapshot(snapshot, options.section);
  if (!compact) return null;
  return {
    key: cacheKey(options),
    version: SECTION_CACHE_VERSION,
    accountScope: options.accountScope || 'public',
    collectionId: options.collectionId,
    section: options.section,
    libraryId: options.libraryId || null,
    scope: options.scope || 'collection',
    cachedAt: Date.now(),
    snapshot: compact,
  };
}

export async function writeCachedSection(options, snapshot) {
  const entry = cacheEntry(options, snapshot);
  if (!entry) return false;
  await withStore('readwrite', (store) => store.put(entry)).catch(() => null);
  return true;
}

function snapshotEntries(options, snapshot) {
  if (!canPersistSnapshot(snapshot)) return [];
  const scope = { ...options, collectionId: snapshot.collectionId };
  return [
    ...(snapshot.loadedLibraries || []).map((libraryId) => cacheEntry({ ...scope, libraryId }, snapshot)),
    ...(snapshot.loadedSections || []).map((section) => cacheEntry({ ...scope, section }, snapshot)),
  ].filter(Boolean);
}

export async function writeCachedSnapshot(options = {}, snapshot) {
  if (!canPersistSnapshot(snapshot)) return false;
  const entries = snapshotEntries(options, snapshot);
  await withStore('readwrite', (store) => {
    for (const entry of entries) store.put(entry);
  }).catch(() => null);
  return true;
}

export async function deleteCachedSection(options) {
  await withStore('readwrite', (store) => store.delete(cacheKey(options))).catch(() => null);
}

export function clearCachedAccount(accountScope) {
  return replaceCachedAccountSnapshot({ accountScope });
}

export async function replaceCachedAccountSnapshot(options, snapshot) {
  const entries = snapshotEntries(options, snapshot);
  await withStore('readwrite', (store) => {
    const request = store.index('accountScope').openCursor(IDBKeyRange.only(options.accountScope));
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      } else {
        for (const entry of entries) store.put(entry);
      }
    };
  }).catch(() => null);
}
