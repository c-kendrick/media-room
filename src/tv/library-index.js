import { indexShelfItems } from '../media-index.js';
import { pairedShelfSegments } from '../shelf-order.js';

// Belongs to one immutable collection snapshot. Keep only the active and
// two previous libraries so a trip through all three default libraries
// can reuse sorted rows without retaining every custom library.
export function createTvLibraryIndex(media, mediaShelves, mainWatchlist, getSection) {
  const allItems = (media || []).filter(item => !item.deleted_at && !item.optimistic);
  const recent = [];

  return function select(library) {
    const id = library?.id;
    const type = library?.type || 'screen';
    const hit = recent.findIndex(entry => entry.id === id && entry.type === type && entry.hasLibrary === !!library);
    if (hit >= 0) {
      if (hit > 0) recent.unshift(recent.splice(hit, 1)[0]);
      return recent[0].value;
    }

    const shelves = (mediaShelves || []).filter(shelf => !shelf.deleted_at && (
      mainWatchlist || (library ? shelf.library_id === id : shelf.section === 'screen')
    ));
    const visible = new Set(shelves.map(shelf => shelf.shelf_id));
    const libraryItems = mainWatchlist ? allItems : allItems.filter(item => (
      getSection(item) === type
      && (!library || item.library_id === id || item.lists?.some(shelfId => visible.has(shelfId)))
    ));
    const shelfItems = indexShelfItems(libraryItems, media || [], shelves);
    const shelfPages = new Map(shelves.map(({ shelf_id }) =>
      [shelf_id, pairedShelfSegments(shelfItems.get(shelf_id) || [])]));
    const value = { shelves, allItems, libraryItems, shelfItems, shelfPages };
    recent.unshift({ id, type, hasLibrary: !!library, value });
    if (recent.length > 3) recent.pop();
    return value;
  };
}
