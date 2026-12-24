import { mediaReactionIdentity } from './media-reactions.js';

export const STAR_RATING_STEPS = Array.from({ length: 10 }, (_, index) => (index + 1) / 2);

export function normalizeStarRating(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0.5 || number > 5 || !Number.isInteger(number * 2)) return null;
  return number;
}

export function matchesStarRatings(value, selectedRatings) {
  if (!selectedRatings.length) return true;
  const rating = normalizeStarRating(value);
  return rating !== null && selectedRatings.includes(String(rating));
}

function itemRowId(item) {
  return item?.database_id ?? item?.id ?? null;
}

function normalizedCreator(item) {
  const value = String(item?.director || item?.creator || '').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
  return value || null;
}

function comparableProviderIds(item) {
  const type = String(item?.type || '').trim().toLowerCase();
  const ids = item?.external_ids && typeof item.external_ids === 'object' ? item.external_ids : {};
  const result = {};
  if (type === 'film' || type === 'movie' || type === 'television' || type === 'tv') {
    const tmdbType = (type === 'film' || type === 'movie') ? 'movie' : 'tv';
    const rawTmdb = ids.tmdb ?? ids.tmdb_id;
    const tmdbVal = rawTmdb && typeof rawTmdb === 'object' ? (rawTmdb[tmdbType] ?? rawTmdb.id) : rawTmdb;
    const tmdbMatch = String(tmdbVal ?? '').trim().match(new RegExp(`^(?:${tmdbType}:)?([1-9][0-9]{0,9})$`));
    if (tmdbMatch) result.tmdb = tmdbMatch[1];
    const imdbMatch = String(ids.imdb ?? ids.imdb_id ?? '').trim().toLowerCase().match(/^(tt[0-9]+)$/);
    if (imdbMatch) result.imdb = imdbMatch[1];
  } else if (type === 'book') {
    const olRaw = String(ids.open_library ?? ids.openlibrary ?? ids.open_library_id ?? '').toUpperCase();
    const olWork = olRaw.match(/(?:^|\/)OL([0-9]+W)\/?$/);
    if (olWork) result.open_library_work = olWork[1];
    const olEd = olRaw.match(/(?:^|\/)OL([0-9]+M)\/?$/);
    if (olEd) result.open_library_edition = olEd[1];
    const gbMatch = String(ids.google_books ?? ids.google_books_id ?? '').trim().match(/^([A-Za-z0-9_-]+)$/);
    if (gbMatch) result.google_books = gbMatch[1];
  } else if (type === 'game') {
    const steam = String(ids.steam ?? ids.steam_app_id ?? ids.steam_id ?? '').trim().match(/^([1-9][0-9]*)$/);
    if (steam) result.steam = steam[1];
    const rawg = String(ids.rawg ?? ids.rawg_id ?? '').trim().match(/^([1-9][0-9]*)$/);
    if (rawg) result.rawg = rawg[1];
    const sgdb = String(ids.steamgriddb ?? ids.steamgriddb_id ?? '').trim().match(/^([1-9][0-9]*)$/);
    if (sgdb) result.steamgriddb = sgdb[1];
  }
  return result;
}

function provisionalCanMatchTarget(targetItem, candidate, workKey) {
  const targetId = itemRowId(targetItem);
  const candidateId = itemRowId(candidate);
  if (targetId && candidateId && targetId === candidateId) return true;
  if (targetItem?.type && candidate?.type && targetItem.type !== candidate.type) return false;
  if (targetItem?.year == null || candidate?.year == null || Number(targetItem.year) !== Number(candidate.year)) return false;
  if (mediaReactionIdentity(candidate) !== workKey) return false;
  const targetIds = comparableProviderIds(targetItem);
  const candidateIds = comparableProviderIds(candidate);
  const sharedKeys = Object.keys(targetIds).filter((key) => key in candidateIds);
  if (sharedKeys.length > 0) {
    if (sharedKeys.includes('open_library_work') && targetIds.open_library_work === candidateIds.open_library_work) return true;
    if (sharedKeys.some((key) => targetIds[key] !== candidateIds[key])) return false;
  }
  const targetCreator = normalizedCreator(targetItem);
  const candidateCreator = normalizedCreator(candidate);
  if (targetCreator && candidateCreator && targetCreator !== candidateCreator) return false;
  return true;
}

export function applyMatchingStarRating(snapshot, collectionId, workKey, ratingForItem, canonicalTitleId = null, options = null) {
  if (snapshot?.mainWatchlist || snapshot?.collectionId !== collectionId || !snapshot?.media?.length) return snapshot;
  const affectedSet = Array.isArray(options?.affectedItemIds) ? new Set(options.affectedItemIds) : null;
  const strictCanonical = Boolean(options?.strictCanonical);
  const targetItem = options?.targetItem || null;
  let changed = false;
  const media = snapshot.media.map((item) => {
    if ((item.collection_id ?? snapshot.collectionId) !== collectionId) return item;
    let matches;
    if (affectedSet) {
      matches = affectedSet.has(itemRowId(item));
    } else if (strictCanonical) {
      matches = canonicalTitleId
        ? item.canonical_title_id === canonicalTitleId
        : !item.canonical_title_id && (targetItem ? provisionalCanMatchTarget(targetItem, item, workKey) : false);
    } else {
      const matchesCanonical = Boolean(canonicalTitleId && item.canonical_title_id && item.canonical_title_id === canonicalTitleId);
      const matchesLegacy = !(canonicalTitleId && item.canonical_title_id) && mediaReactionIdentity(item) === workKey;
      matches = matchesCanonical || matchesLegacy;
    }
    if (!matches) return item;
    const rating = ratingForItem(item);
    if (rating === item.star_rating) return item;
    changed = true;
    return { ...item, star_rating: rating };
  });
  return changed ? { ...snapshot, media } : snapshot;
}
