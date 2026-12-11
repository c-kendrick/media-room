export const itemFocusId = (item) => `item:${item.item_id}`;

export function moveShelfItem(segments, page, focus, direction) {
  const rows = segments[page] || [];
  const row = rows.findIndex((items) => items.some((item) => itemFocusId(item) === focus));
  if (row < 0) return null;
  const column = rows[row].findIndex((item) => itemFocusId(item) === focus);

  if (direction === 'Up' || direction === 'Down') {
    const nextRow = rows[row + (direction === 'Up' ? -1 : 1)];
    const item = nextRow?.[Math.min(column, nextRow.length - 1)];
    return { page, focus: item ? itemFocusId(item) : direction === 'Up' ? 'pick' : 'sets' };
  }

  const step = direction === 'Right' ? 1 : -1;
  const adjacent = rows[row][column + step];
  if (adjacent) return { page, focus: itemFocusId(adjacent) };
  const next = segments[page + step];
  if (!next) return { page, edge: direction };
  const nextRow = next[row]?.length ? next[row] : next.find((items) => items.length);
  const item = step === 1 ? nextRow?.[0] : nextRow?.at(-1);
  return item ? { page: page + step, focus: itemFocusId(item) } : { page, edge: direction };
}

export function directionalTarget(origin, candidates, direction) {
  const vertical = direction === 'Up' || direction === 'Down';
  const backwards = direction === 'Left' || direction === 'Up';
  const primary = vertical ? 'y' : 'x';
  const cross = vertical ? 'x' : 'y';
  const size = vertical ? 'width' : 'height';
  let best = null;
  let bestScore = Infinity;
  for (const candidate of candidates) {
    const distance = (candidate[primary] - origin[primary]) * (backwards ? -1 : 1);
    if (distance < 2) continue;
    const offset = Math.abs(candidate[cross] - origin[cross]);
    const overlap = offset <= (origin[size] + candidate[size]) / 2 - 2;
    const score = distance + offset * 2 + (overlap ? 0 : 100);
    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best?.element;
}
