import { sydneyCalendarDay } from './home-update.js';
import { libraryTypeForMedia } from './library-system.js';
import { normalizeLoggedDate } from './logged-date.js';

const screenActions = [
  ['watched', 'Mark as watched', 'Watched'],
  ['rewatched', 'Record a rewatch', 'Rewatched'],
];

const actions = {
  film: screenActions,
  television: screenActions,
  book: [
    ['reading_started', 'Start reading', 'Started reading'],
    ['reading_finished', 'Finish reading', 'Finished reading'],
    ['reread', 'Record a reread', 'Reread'],
  ],
  game: [
    ['playing_started', 'Start playing', 'Started playing'],
    ['played', 'Record a play', 'Played'],
    ['completed', 'Mark as completed', 'Completed'],
    ['replayed', 'Record a replay', 'Replayed'],
  ],
};

export function mediaActivityActions(type) {
  return Object.hasOwn(actions, type) ? actions[type] : [];
}
export function mediaActivityDate(value, now = new Date()) {
  const date = normalizeLoggedDate(value);
  return date && date <= sydneyCalendarDay(now) ? date : null;
}


export function mediaActivityOriginShelf(item, shelves, originId, collectionId, mainWatchlist) {
  if (!originId || !item.lists?.includes(originId)) return null;
  return shelves?.find((shelf) => shelf.shelf_id === originId && !shelf.virtual && !shelf.deleted_at
    && (shelf.sourceSection || shelf.section) === libraryTypeForMedia(item.type)
    && (!mainWatchlist || shelf.sourceCollectionId === collectionId)) || null;
}
