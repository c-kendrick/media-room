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

export function applyMatchingStarRating(snapshot, collectionId, workKey, ratingForItem, canonicalTitleId = null) {
  if (snapshot?.mainWatchlist || snapshot?.collectionId !== collectionId || !snapshot?.media?.length) return snapshot;
  let changed = false;
  const media = snapshot.media.map((item) => {
    if ((item.collection_id ?? snapshot.collectionId) !== collectionId) return item;
    const matchesCanonical = Boolean(canonicalTitleId && item.canonical_title_id && item.canonical_title_id === canonicalTitleId);
    const matchesLegacy = !(canonicalTitleId && item.canonical_title_id) && mediaReactionIdentity(item) === workKey;
    if (!matchesCanonical && !matchesLegacy) return item;
    const rating = ratingForItem(item);
    if (rating === item.star_rating) return item;
    changed = true;
    return { ...item, star_rating: rating };
  });
  return changed ? { ...snapshot, media } : snapshot;
}
