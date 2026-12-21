import { shelfInsertionPosition } from './shelf-membership.js';

export function pendingAddedMedia(item, id, shelfIds, shelves, placement) {
  return {
    ...item,
    item_id: id,
    database_id: id,
    lists: shelfIds,
    list_positions: Object.fromEntries(shelfIds.map((shelfId) => [
      shelfId, shelfInsertionPosition(shelves.find((shelf) => shelf.shelf_id === shelfId), placement),
    ])),
    interests: [],
    likes: [],
    priorities: [],
    optimistic: true,
    created_at: new Date().toISOString(),
  };
}

export function visibleMediaWithAdditions(media, pending) {
  if (!pending.length) return media;
  const confirmed = new Set(media.map(({ database_id }) => database_id));
  return [...media, ...pending.filter(({ database_id }) => !confirmed.has(database_id))];
}

export function reconcileAddedMedia(media, pending, { memberships, replayed, activity_logged, ...row }) {
  const existing = media.find(({ database_id }) => database_id === row.id);
  const confirmed = {
    ...pending,
    ...existing,
    ...row,
    item_id: row.legacy_id || row.id,
    database_id: row.id,
    added_at: row.created_at ?? existing?.added_at ?? pending.created_at,
    contributorId: row.contributor_id ?? null,
    contributedShelfId: row.contributed_to_shelf_id ?? null,
    optimistic: false,
    details_loaded: Object.hasOwn(row, 'description'),
    ...(Array.isArray(memberships) ? {
      lists: memberships.map(({ shelf_id }) => shelf_id),
      list_positions: Object.fromEntries(memberships.map(({ shelf_id, position }) => [shelf_id, position])),
    } : {}),
  };
  return existing
    ? media.map((item) => item === existing ? confirmed : item)
    : [...media, confirmed];
}
