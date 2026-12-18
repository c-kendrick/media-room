import { normalizeLoggedDate } from './logged-date.js';
import { normalizeStarRating } from './star-rating.js';

export const SHELF_SET_SIZE = 7;

export function membershipIdentity(item) {
  return item.membership_id || item.database_id || item.item_id;
}

export function legacyVisualOrderToCanonical(items) {
  const midpoint = Math.ceil(items.length / 2);
  const lanes = [items.slice(0, midpoint), items.slice(midpoint)];
  const ordered = [];
  const segmentCount = Math.ceil(Math.max(...lanes.map((lane) => lane.length), 0) / SHELF_SET_SIZE);
  for (let segment = 0; segment < segmentCount; segment += 1) {
    for (const lane of lanes) ordered.push(...lane.slice(segment * SHELF_SET_SIZE, (segment + 1) * SHELF_SET_SIZE));
  }
  return ordered;
}

export function createShelfDraft(items, dateOrder = 'manual') {
  return { items, dateOrder, originalIdentities: items.map(membershipIdentity) };
}

export function canMoveShelfItem(draft, fromIndex, toIndex) {
  const from = draft.items[fromIndex];
  const to = draft.items[toIndex];
  return Boolean(from && to && (draft.dateOrder === 'manual'
    || normalizeLoggedDate(from.logged_on) === normalizeLoggedDate(to.logged_on)));
}

export function moveToPosition(draft, identity, position) {
  const target = position - 1;
  const source = draft.items.findIndex((item) => membershipIdentity(item) === identity);
  if (source === target || !canMoveShelfItem(draft, source, target)) return draft;
  const items = [...draft.items];
  const [item] = items.splice(source, 1);
  items.splice(target, 0, item);
  return { ...draft, items };
}

function sortShelfValues(items, valueForItem, compare) {
  const sorted = items.map((item) => ({ item, value: valueForItem(item) }));
  sorted.sort((left, right) => {
    if (left.value === null || right.value === null) return Number(left.value === null) - Number(right.value === null);
    return compare(left.value, right.value);
  });
  return sorted.every(({ item }, index) => item === items[index]) ? items : sorted.map(({ item }) => item);
}

export function sortShelfItemsByLoggedDate(items, direction) {
  return sortShelfValues(items, (item) => normalizeLoggedDate(item.logged_on), (left, right) => (
    direction === 'recent' ? right.localeCompare(left) : left.localeCompare(right)
  ));
}

export function setShelfDraftDateOrder(draft, dateOrder) {
  const items = dateOrder === 'manual' ? draft.items : sortShelfItemsByLoggedDate(draft.items, dateOrder);
  return items === draft.items && draft.dateOrder === dateOrder ? draft : { ...draft, items, dateOrder };
}

export function sortShelfDraftByStars(draft, direction) {
  if (draft.dateOrder !== 'manual') return draft;
  const items = sortShelfValues(draft.items, (item) => normalizeStarRating(item.star_rating), (left, right) => (
    direction === 'highest' ? right - left : left - right
  ));
  return items === draft.items ? draft : { ...draft, items };
}

export function validateShelfDraft(draft) {
  const actual = draft.items.map(membershipIdentity).sort();
  const expected = [...draft.originalIdentities].sort();
  if (actual.length !== expected.length || actual.some((identity, index) => identity !== expected[index])) {
    return ['The draft changed a shelf membership unexpectedly. Cancel and reopen the arranger.'];
  }
  return [];
}

export function serializeShelfDraft(draft) {
  const [error] = validateShelfDraft(draft);
  if (error) throw new Error(error);
  return draft.items;
}

export function canonicalSets(items) {
  return Array.from({ length: Math.ceil(items.length / SHELF_SET_SIZE) }, (_, index) => items.slice(index * SHELF_SET_SIZE, (index + 1) * SHELF_SET_SIZE));
}

export function pairedShelfSegments(items) {
  const sets = canonicalSets(items);
  return Array.from({ length: Math.ceil(sets.length / 2) }, (_, index) => [sets[index * 2] || [], sets[index * 2 + 1] || []]);
}
