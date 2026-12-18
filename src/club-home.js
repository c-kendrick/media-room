export const CLUB_ACTIVITY = { id: 'club-activity', label: 'Club Activity' };
export const CLUB_FAVOURITES = { id: 'club-favourites', label: 'Club Favourites' };
const CLUB_WATCHLISTS = 'Club Watchlists';
const TOPMOST = 'main-priority-watchlist';

export function clubHomeSections(shelves, { activity, favourites }) {
  const sections = [activity && CLUB_ACTIVITY, favourites && CLUB_FAVOURITES].filter(Boolean);
  const index = shelves.findIndex(({ shelf_id: id }) => id !== TOPMOST && !/^(seasonal|spotlight)-/.test(id));
  const insertion = index < 0 ? shelves.length : index;
  return { insertion, sections };
}

export function clubSectionLinks(shelves, sections) {
  const shelfLink = (shelf) => ({ id: 'shelf-' + shelf.shelf_id, label: shelf.name });
  const featured = shelves.filter(({ shelf_id }) => /^(seasonal|spotlight)-/.test(shelf_id)).map(shelfLink);
  const watchlist = shelves.find(({ clubHomeMember }) => clubHomeMember);
  return [...sections, ...featured, ...(watchlist ? [{ ...shelfLink(watchlist), label: CLUB_WATCHLISTS }] : [])];
}

export function clubMediaItem(media) {
  return { ...media, item_id: media.id, database_id: media.id };
}
