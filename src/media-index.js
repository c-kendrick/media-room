import { sortShelfItemsByLoggedDate } from './shelf-order.js';

function shelfPosition(item, shelfId, fallback = Number.MAX_SAFE_INTEGER) {
  const value = item.list_positions?.[shelfId];
  return Number.isFinite(Number(value)) ? Number(value) : fallback;
}

function sourceOrderIndex(sourceOrder) {
  return new Map(sourceOrder.map((item, index) => [item.item_id, index]));
}

function compareShelfItems(shelfId, sourceIndex) {
  return (firstItem, secondItem) => {
    const first = shelfPosition(firstItem, shelfId);
    const second = shelfPosition(secondItem, shelfId);
    if (first !== second) return first - second;
    return (sourceIndex.get(firstItem.item_id) ?? 0) - (sourceIndex.get(secondItem.item_id) ?? 0);
  };
}

export function sortShelfItems(items, shelfId, sourceOrder = []) {
  return [...items].sort(compareShelfItems(shelfId, sourceOrderIndex(sourceOrder)));
}

export function indexShelfItems(items, sourceOrder = [], shelves = []) {
  const indexed = new Map();
  const sourceIndex = sourceOrderIndex(sourceOrder);
  const dateOrders = new Map(shelves.filter(({ datedItems, dateOrder }) =>
    datedItems && (dateOrder === 'earliest' || dateOrder === 'recent')).map((shelf) => [shelf.shelf_id, shelf.dateOrder]));
  for (const item of items) {
    for (const shelfId of item.lists || []) {
      const shelfItems = indexed.get(shelfId);
      if (shelfItems) shelfItems.push(item);
      else indexed.set(shelfId, [item]);
    }
  }
  for (const [shelfId, shelfItems] of indexed) {
    shelfItems.sort(compareShelfItems(shelfId, sourceIndex));
    const dateOrder = dateOrders.get(shelfId);
    if (dateOrder) indexed.set(shelfId, sortShelfItemsByLoggedDate(shelfItems, dateOrder));
  }
  return indexed;
}
