import assert from 'node:assert/strict';
import test from 'node:test';
import { buildWrappedModel } from '../src/wrapped-model.js';
import { personalScenes, viewMetric } from '../src/wrapped-programme.js';
import { SAMPLE_VIEWER_ID, sampleWrapped } from '../src/wrapped-sample.js';

test('Wrapped platform ownership counts deduplicate works across declared platforms without inferring play', () => {
  const owner = 'member';
  const items = [
    { id: 'both', title: 'Across platforms', type: 'game' },
    { id: 'switch', title: 'Switch exclusive', type: 'game' },
    { id: 'pc', title: 'PC exclusive', type: 'game' },
    { id: 'private', title: 'Private game', type: 'game', personal: true },
    { id: 'reading', title: 'On the nightstand', type: 'book' },
  ].map((item) => ({ ...item, owner_id: owner, library_id: item.type === 'book' ? 'books' : 'games', collection_id: owner }));
  const locations = [
    ['switch', 'ownership_switch', ['both', 'switch']],
    ['pc', 'ownership_pc', ['both', 'pc']],
    ['private', 'ownership_pc', ['private']],
    ['in-progress', 'current', ['switch']],
    ['nightstand', 'current', ['reading']],
    ['picks', 'favourites', ['both']],
    ['Recommendations from Ben', 'recommendations', ['pc']],
  ];
  const model = buildWrappedModel({
    year: 2026, members: [{ id: owner, name: 'Member' }], items, matches: [], reactions: [],
    libraries: [{ id: 'games', name: 'Video Games', owner_id: owner }, { id: 'books', name: 'Books', owner_id: owner }],
    shelves: locations.map(([id]) => ({ id, name: id, owner_id: owner,
      library_id: id === 'nightstand' ? 'books' : 'games', personal: id === 'private' })),
    memberships: locations.flatMap(([shelf_id, , memberships]) => memberships.map((media_item_id) => ({ shelf_id, media_item_id }))),
    sources: locations.map(([shelf_id, classification]) => ({ shelf_id, classification, history_year: 0 })),
  }, owner);
  const [member] = model.people;
  for (const [id, expected] of Object.entries({
    'game.owned': 3, 'game.owned.switch': 2, 'game.owned.pc': 2, 'game.owned.ps5': null,
    'game.current': 1, 'book.current': 1, 'history.games': null, 'history.books': null, 'history.films': null,
    'catalogue.favourites': 1, 'catalogue.recommendations': 1,
  })) assert.equal(viewMetric(member, id).value, expected, id);
  assert.equal(viewMetric(model.personal, 'game.owned.pc').value, 3);
  const scenes = personalScenes(member, 2026);
  assert.ok(scenes.find(({ theme }) => theme === 'game').collections.some(({ label }) => label === 'Currently playing'));
  assert.ok(scenes.find(({ theme }) => theme === 'book').collections.some(({ label }) => label === 'Currently reading'));
  assert.ok(scenes.find(({ label }) => label === 'Your favourites').collections.some(({ label }) => label === 'Recommendations from Ben'));
});

test('the Sample Edition exercises every valid half-star rating', () => {
  let seed = 101;
  const payload = sampleWrapped(() => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  });
  assert.deepEqual([...new Set(payload.items.map(({ star_rating }) => star_rating).filter(Boolean))].sort((a, b) => a - b),
    [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5]);
  const model = buildWrappedModel(payload, SAMPLE_VIEWER_ID);
  const scene = personalScenes(model.personal, 2026).find(({ kind }) => kind === 'rough-cuts');
  assert.equal(scene.collection.titles.length, 7);
  assert.doesNotMatch(scene.copy, /starting at/);
});
