import { sortLibraries } from './library-system.js';

export const RECENT_LIBRARIES_KEY_PREFIX = 'recentLibraries:';
export const RECENT_LIBRARIES_DISPLAY_LIMIT = 2;
export const RECENT_LIBRARIES_STORAGE_LIMIT = 10;

// Toggle to disable recent-library sub-links on mobile viewports cleanly if needed.
export const SHOW_RECENT_LIBRARIES_ON_MOBILE = true;

export function recentLibrariesKey(userId, collectionId) {
  const user = String(userId || '').trim();
  const collection = String(collectionId || '').trim();
  if (!user || !collection) return '';
  return `${RECENT_LIBRARIES_KEY_PREFIX}${user}:${collection}`;
}

export function normalizeRecentLibraryIds(ids, limit = RECENT_LIBRARIES_STORAGE_LIMIT) {
  if (!Array.isArray(ids) || limit <= 0) return [];
  const normalized = [];
  const seen = new Set();
  for (const value of ids) {
    if (typeof value !== 'string') continue;
    const id = value.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    normalized.push(id);
    if (normalized.length >= limit) break;
  }
  return normalized;
}

export function updateRecentLibraryIds(existingIds, libraryId, limit = RECENT_LIBRARIES_STORAGE_LIMIT) {
  const id = typeof libraryId === 'string' ? libraryId.trim() : '';
  if (!id) return normalizeRecentLibraryIds(existingIds, limit);
  return normalizeRecentLibraryIds([id, ...(Array.isArray(existingIds) ? existingIds : [])], limit);
}

export function readRecentLibraryIds(userId, collectionId, storage) {
  const key = recentLibrariesKey(userId, collectionId);
  if (!key) return [];
  try {
    const raw = (storage === undefined ? globalThis.window?.localStorage : storage)?.getItem(key);
    if (!raw) return [];
    return normalizeRecentLibraryIds(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function recordRecentLibrary(userId, collectionId, libraryId, storage) {
  const key = recentLibrariesKey(userId, collectionId);
  const existing = readRecentLibraryIds(userId, collectionId, storage);
  const id = typeof libraryId === 'string' ? libraryId.trim() : '';
  if (!key || !id) return existing;
  const next = updateRecentLibraryIds(existing, id);
  try {
    (storage === undefined ? globalThis.window?.localStorage : storage)?.setItem(key, JSON.stringify(next));
  } catch {
    // Storage can be unavailable in strict privacy modes; navigation must still work.
  }
  return next;
}

export function resolveRecentLibraries(accessibleLibraries, recentIds = [], limit = RECENT_LIBRARIES_DISPLAY_LIMIT) {
  if (!Array.isArray(accessibleLibraries) || limit <= 0) return [];
  const activeLibraries = sortLibraries(
    accessibleLibraries.filter((library) => library && !library.deleted_at && library.id),
  );
  if (!activeLibraries.length) return [];

  const byId = new Map(activeLibraries.map((library) => [library.id, library]));
  const picked = [];
  const usedIds = new Set();

  for (const id of normalizeRecentLibraryIds(recentIds, activeLibraries.length + (recentIds?.length || 0))) {
    const live = byId.get(id);
    if (!live || usedIds.has(live.id)) continue;
    usedIds.add(live.id);
    picked.push(live);
    if (picked.length >= limit) return picked;
  }

  for (const library of activeLibraries) {
    if (usedIds.has(library.id)) continue;
    usedIds.add(library.id);
    picked.push(library);
    if (picked.length >= limit) break;
  }

  return picked;
}
