export const HOME_FEATURES = [
  { id: 'home_redesign', name: 'Home redesign', description: 'Club Home, with member watchlists rotating every Monday in Sydney.' },
  { id: 'christmas_shelf', name: 'Christmas shelf', description: 'Home for Christmas, directly beneath the club watchlist.', requires: 'home_redesign' },
  { id: 'christmas_theme', name: 'Christmas decorations', description: 'Evergreen, cranberry and warm lights throughout the Media Room.' },
];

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

export function rotatedMemberShelfOrder(shelves, memberIds, day) {
  const stableMembers = [...new Set(memberIds)].sort();
  if (!stableMembers.length) return shelves;
  const week = Math.floor((Date.parse(day + 'T00:00:00Z') - rotationAnchor) / weekLength);
  const offset = ((week % stableMembers.length) + stableMembers.length) % stableMembers.length;
  const rotated = [...stableMembers.slice(offset), ...stableMembers.slice(0, offset)];
  const rank = new Map(rotated.map((id, index) => [id, index]));
  return [...shelves].sort((a, b) => Number(Boolean(b.virtual)) - Number(Boolean(a.virtual))
    || (rank.get(a.sourceOwnerId) ?? rotated.length) - (rank.get(b.sourceOwnerId) ?? rotated.length));
}

export function presentClubHome(snapshot, { clubName, memberIds, day, christmasItems, decorations }) {
  const mediaShelves = rotatedMemberShelfOrder(snapshot.mediaShelves, memberIds, day).map((shelf) => {
    if (shelf.shelf_id === 'main-priority-watchlist') return { ...shelf, ownerName: null, name: clubName + ' Watchlist' };
    if (!shelf.ownerName) return shelf;
    return {
      ...shelf, ownerName: null, clubHomeMember: true, name: (shelf.sourceOwnerName || shelf.ownerName) + ' Watchlist',
      subtitle: [shelf.name.toLowerCase() === 'watchlist' ? '' : shelf.name, shelf.subtitle].filter(Boolean).join(' · '),
    };
  });
  if (!christmasItems.length) return { ...snapshot, mediaShelves };
  const seasonalShelf = {
    shelf_id: CHRISTMAS.id, name: CHRISTMAS.title, subtitle: CHRISTMAS.subtitle,
    section: 'screen', virtual: true, seasonal: true, decorated: decorations,
  };
  const itemById = new Map(snapshot.media.map((item) => [item.database_id, item]));
  const seasonalCopies = new Map(christmasItems.map((row, index) => {
    const original = itemById.get(row.id);
    const item = original || { ...row.card, item_id: row.id, database_id: row.id };
    return [row.id, {
      ...item,
      lists: [...(item.lists || []), CHRISTMAS.id],
      list_positions: { ...item.list_positions, [CHRISTMAS.id]: index },
      seasonalWatchlisted: row.watchlisted,
    }];
  }));
  return {
    ...snapshot,
    mediaShelves: [...mediaShelves.slice(0, 1), seasonalShelf, ...mediaShelves.slice(1)],
    media: [...snapshot.media.map((item) => seasonalCopies.get(item.database_id) || item),
      ...[...seasonalCopies.values()].filter((item) => !itemById.has(item.database_id))],
  };
}
