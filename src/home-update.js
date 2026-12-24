import { mediaReactionIdentity } from './media-reactions.js';
import { normalizeStarRating } from './star-rating.js';

export const CHRISTMAS = {
  id: 'seasonal-christmas',
  title: 'Home for Christmas',
  subtitle: 'Christmas · 1st December – 27th December',
  start: '12-01',
  end: '12-27',
  tier: 'major',
};

const sydneyDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit',
});
const dayLength = 24 * 60 * 60 * 1000;
const weekLength = 7 * dayLength;
const sydneyOffset = new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Sydney', timeZoneName: 'longOffset' });
const rotationAnchor = Date.UTC(2026, 11, 14);

export function sydneyCalendarDay(now = new Date()) {
  const { year, month, day } = Object.fromEntries(sydneyDate.formatToParts(now).map(({ type, value }) => [type, value]));
  return [year, month, day].join('-');
}

export function nextSydneyMidnight(now = new Date()) {
  const nextDayUtc = Date.parse(sydneyCalendarDay(now) + 'T00:00:00Z') + dayLength;
  // Probe the preceding Sydney evening so a daylight-saving change later
  // on the next calendar day doesn't affect the offset at its midnight.
  const offset = sydneyOffset.formatToParts(nextDayUtc - 14 * 60 * 60 * 1000)
    .find(({ type }) => type === 'timeZoneName').value;
  const [hours, minutes] = offset.slice(4).split(':').map(Number);
  return nextDayUtc - (hours * 60 + minutes) * 60 * 1000;
}

export function validCalendarDay(day) {
  if (typeof day !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(day)) return false;
  const parsed = new Date(day + 'T00:00:00Z');
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === day;
}

export function eventInSeason(event, day) {
  const monthDay = day.slice(5);
  return monthDay >= event.start && monthDay <= event.end;
}

export function rotatedClubMemberIds(memberIds, day) {
  const stableMembers = [...new Set(memberIds)].sort();
  if (!stableMembers.length) return stableMembers;
  const week = Math.floor((Date.parse(day + 'T00:00:00Z') - rotationAnchor) / weekLength);
  const offset = ((week % stableMembers.length) + stableMembers.length) % stableMembers.length;
  return [...stableMembers.slice(offset), ...stableMembers.slice(0, offset)];
}

export function rotatedMemberShelfOrder(shelves, memberIds, day) {
  const rotated = rotatedClubMemberIds(memberIds, day);
  if (!rotated.length) return shelves;
  const rank = new Map(rotated.map((id, index) => [id, index]));
  return [...shelves].sort((a, b) => Number(Boolean(b.virtual)) - Number(Boolean(a.virtual))
    || (rank.get(a.sourceOwnerId) ?? rotated.length) - (rank.get(b.sourceOwnerId) ?? rotated.length));
}

export function presentClubHome(snapshot, { clubName, memberIds, day, christmasItems = [], featuredShelves = [], viewerCollectionId = null }) {
  const mediaShelves = rotatedMemberShelfOrder(snapshot.mediaShelves, memberIds, day).map((shelf) => {
    if (shelf.shelf_id === 'main-priority-watchlist') return { ...shelf, ownerName: null, name: clubName + ' Watchlist' };
    if (!shelf.ownerName) return shelf;
    return {
      ...shelf, ownerName: null, clubHomeMember: true, name: (shelf.sourceOwnerName || shelf.ownerName) + ' Watchlist',
      subtitle: [shelf.name.toLowerCase() === 'watchlist' ? '' : shelf.name, shelf.subtitle].filter(Boolean).join(' · '),
    };
  });
  if (!christmasItems.length && !featuredShelves.length) return { ...snapshot, mediaShelves };
  const featured = christmasItems.length ? [{ ...CHRISTMAS, items: christmasItems }, ...featuredShelves] : featuredShelves;
  const featuredRows = featured.map(({ id, title, subtitle, colour, motif }) => ({
    shelf_id: id, name: title, subtitle, colour, motif,
    section: 'screen', virtual: true, seasonal: true,
  }));
  const itemById = new Map(snapshot.media.map((item) => [item.database_id, item]));
  const mediaByWork = new Map();
  const mediaByCanonical = new Map();
  for (const item of snapshot.media) {
    const workKey = mediaReactionIdentity(item);
    if (!mediaByWork.has(workKey)) mediaByWork.set(workKey, item);
    if (item.canonical_title_id && !mediaByCanonical.has(item.canonical_title_id)) {
      mediaByCanonical.set(item.canonical_title_id, item);
    }
  }
  const copies = new Map();
  for (const { id, items } of featured) {
    items.forEach((row, index) => {
      let item = copies.get(row.id) || itemById.get(row.id);
      if (!item) {
        const canonicalId = row.canonicalTitleId || row.card?.canonical_title_id || null;
        const reactionKey = mediaReactionIdentity(row.card);
        const workReactions = (canonicalId && snapshot.reactionsByWork?.[`canonical:${canonicalId}`])
          || snapshot.reactionsByWork?.[reactionKey];
        const matchingSnapshotItem = (canonicalId && mediaByCanonical.get(canonicalId))
          || mediaByWork.get(reactionKey);
        const likes = workReactions?.like ?? matchingSnapshotItem?.likes;
        const priorities = workReactions?.priority ?? matchingSnapshotItem?.priorities;
        item = {
          ...row.card,
          item_id: row.id,
          database_id: row.id,
          ...(likes ? { likes } : {}),
          ...(priorities ? { priorities } : {}),
          ...(matchingSnapshotItem?.watchDemand ? {
            watchDemand: matchingSnapshotItem.watchDemand,
            watchlistedBy: matchingSnapshotItem.watchlistedBy || [],
            ...(matchingSnapshotItem.interestPriorities ? { interestPriorities: matchingSnapshotItem.interestPriorities } : {}),
            demandCount: matchingSnapshotItem.demandCount,
          } : {}),
        };
      }
      const collectionId = row.card?.collection_id ?? item.collection_id;
      const seasonalStarRating = Object.hasOwn(row, 'viewerStarRating')
        ? normalizeStarRating(row.viewerStarRating)
        : Object.hasOwn(item, 'seasonalStarRating')
          ? item.seasonalStarRating
          : (viewerCollectionId && collectionId === viewerCollectionId
            ? normalizeStarRating(row.card?.star_rating ?? item.star_rating)
            : null);
      copies.set(row.id, {
        ...item,
        lists: [...(item.lists || []), id],
        list_positions: { ...item.list_positions, [id]: index },
        seasonalWatchlisted: row.watchlisted,
        seasonalCollectionOwner: snapshot.collectionOwnerNames?.[collectionId],
        seasonalStarRating,
        animationAudience: row.audience || item.animationAudience,
      });
    });
  }
  const top = mediaShelves.findIndex((shelf) => shelf.shelf_id === 'main-priority-watchlist');
  const insertAt = top + 1;
  return {
    ...snapshot,
    mediaShelves: [...mediaShelves.slice(0, insertAt), ...featuredRows, ...mediaShelves.slice(insertAt)],
    media: [...snapshot.media.map((item) => copies.get(item.database_id) || item),
      ...[...copies.values()].filter((item) => !itemById.has(item.database_id))],
  };
}

export function isHomeFeatureShelf(id) {
  return typeof id === 'string' && /^(seasonal|spotlight)-/.test(id);
}
