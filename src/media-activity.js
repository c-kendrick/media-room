import { sydneyCalendarDay } from './home-update.js';
import { normalizeLoggedDate } from './logged-date.js';

const screenActions = [
  ['watched', 'Mark as watched', 'Watched', ['watched', 'previous']],
  ['rewatched', 'Record a rewatch', 'Rewatched', ['watched', 'previous']],
];

const actions = {
  film: screenActions,
  television: screenActions,
  book: [
    ['reading_started', 'Start reading', 'Started reading', ['current']],
    ['reading_finished', 'Finish reading', 'Finished reading', ['read']],
    ['reread', 'Record a reread', 'Reread', ['read']],
  ],
  game: [
    ['playing_started', 'Start playing', 'Started playing', ['current']],
    ['played', 'Record a play', 'Played', ['played']],
    ['completed', 'Mark as completed', 'Completed', ['played']],
    ['replayed', 'Record a replay', 'Replayed', ['played']],
  ],
};

export function mediaActivityActions(type) {
  return Object.hasOwn(actions, type) ? actions[type] : [];
}

export function mediaActivityDate(value, now = new Date()) {
  const date = normalizeLoggedDate(value);
  return date && date <= sydneyCalendarDay(now) ? date : null;
}

export function mediaActivityShelfChoices(shelves, action, date) {
  if (!date) return [];
  return shelves.filter((shelf) => !shelf.contains_item && action?.[3].includes(shelf.kind) &&
    (!shelf.year || Number(shelf.year) === Number(date.slice(0, 4))));
}
