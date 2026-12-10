import { normalizeLoggedDate } from './logged-date.js';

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

export function createShelfDraft(items) {
  return { items, originalIdentities: items.map(membershipIdentity) };
}

export function moveToPosition(draft, identity, position) {
  const target = position - 1;
  if (!Number.isInteger(target) || target < 0 || target >= draft.items.length) return draft;
  const source = draft.items.findIndex((item) => membershipIdentity(item) === identity);
  if (source < 0 || source === target) return draft;
  const items = [...draft.items];
  const [item] = items.splice(source, 1);
  items.splice(target, 0, item);
  return { ...draft, items };
}

export function sortShelfDraftByLoggedDate(draft, direction) {
  const sorted = draft.items.map((item) => ({ item, date: normalizeLoggedDate(item.logged_on) }));
  sorted.sort((left, right) => {
    if (!left.date || !right.date) return Number(!left.date) - Number(!right.date);
    return direction === 'recent' ? right.date.localeCompare(left.date) : left.date.localeCompare(right.date);
  });
  const items = sorted.map(({ item }) => item);
  return items.every((item, index) => item === draft.items[index]) ? draft : { ...draft, items };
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
