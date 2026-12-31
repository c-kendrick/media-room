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
  const watchlist = shelves.find(({ clubHomeMember }) => clubHomeMember);
  return [...sections, ...(watchlist ? [{ id: 'shelf-' + watchlist.shelf_id, label: CLUB_WATCHLISTS }] : [])];
}

export function clubMediaItem(media) {
  return { ...media, item_id: media.id, database_id: media.id };
}

const sydneyDayFormatter = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Australia/Sydney',
});

export function activityEventDay(entry) {
  if (entry?.occurred_on) return entry.occurred_on;
  if (!entry?.recorded_at) return '';
  const date = new Date(entry.recorded_at);
  if (Number.isNaN(date.getTime())) return '';
  const parts = Object.fromEntries(sydneyDayFormatter.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function compareEventsDesc(a, b) {
  const dayA = activityEventDay(a);
  const dayB = activityEventDay(b);
  if (dayA !== dayB) return dayB < dayA ? -1 : 1;
  const timeA = Date.parse(a?.recorded_at || '') || 0;
  const timeB = Date.parse(b?.recorded_at || '') || 0;
  if (timeA !== timeB) return timeB - timeA;
  const idA = String(a?.id ?? '');
  const idB = String(b?.id ?? '');
  if (idA !== idB) return idB < idA ? -1 : 1;
  return 0;
}

export function groupClubActivity(rows, { limit } = {}) {
  if (!Array.isArray(rows) || !rows.length) return [];
  const sorted = [...rows].sort(compareEventsDesc);
  const groups = new Map();

  for (const entry of sorted) {
    const day = activityEventDay(entry);
    const key = `${entry?.actor_id ?? ''}:${entry?.media?.id ?? ''}:${day}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        id: entry.id,
        actor_id: entry.actor_id,
        member_name: entry.member_name,
        media: entry.media,
        day,
        occurred_on: entry.occurred_on ?? null,
        recorded_at: entry.recorded_at,
        activity_type: entry.activity_type,
        events: [entry],
      };
      groups.set(key, group);
    } else {
      group.events.push(entry);
      if (!group.occurred_on && entry.occurred_on) group.occurred_on = entry.occurred_on;
    }
  }

  const result = [];
  for (const group of groups.values()) {
    const activityTypes = [];
    for (let i = group.events.length - 1; i >= 0; i -= 1) {
      const type = group.events[i].activity_type;
      if (!activityTypes.includes(type)) activityTypes.push(type);
    }
    const openActivityType = group.events.some((event) => event.activity_type === 'note_added')
      ? 'note_added'
      : group.activity_type;
    result.push({
      ...group,
      activity_types: activityTypes,
      open_activity_type: openActivityType,
    });
  }

  return typeof limit === 'number' ? result.slice(0, limit) : result;
}
