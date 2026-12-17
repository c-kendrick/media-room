export const OPTIMISTIC_APPEND_POSITION = Number.MAX_SAFE_INTEGER;

export function shelfInsertionPosition(shelf, placement) {
  return shelf && !shelf.datedItems && placement === 'beginning' ? -OPTIMISTIC_APPEND_POSITION : OPTIMISTIC_APPEND_POSITION;
}

export function applyShelfMemberships(snapshot, databaseId, selectedShelfIds, placement, date) {
  const shelves = new Map((snapshot.mediaShelves || []).map((shelf) => [shelf.shelf_id, shelf]));
  const lists = [...new Set(selectedShelfIds)];
  return {
    ...snapshot,
    media: snapshot.media.map((item) => {
      if (item.database_id !== databaseId) return item;
      return {
        ...item,
        lists,
        ...(date ? { logged_on: date } : {}),
        list_positions: Object.fromEntries(lists.map((shelfId) => [shelfId, item.list_positions?.[shelfId] ?? shelfInsertionPosition(shelves.get(shelfId), placement)])),
      };
    }),
  };
}
