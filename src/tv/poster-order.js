export function shelfPage(pages, savedPage) {
  return Math.max(0, Math.min(Number.isInteger(savedPage) ? savedPage : 0, pages.length - 1));
}

// Match the original stable distance ordering, including the earlier shelf
// first on a tie. Walk only as far as the available download slots require.
function* byDistance(shelves, index) {
  if (!shelves.length) return;
  yield shelves[index];
  for (let distance = 1; index - distance >= 0 || index + distance < shelves.length; distance++) {
    if (index - distance >= 0) yield shelves[index - distance];
    if (index + distance < shelves.length) yield shelves[index + distance];
  }
}

function landing(sets, saved) {
  return sets[shelfPage(sets, saved?.page)];
}

export function* libraryPosterPages(shelves, shelfPages, index, activePage, remembered) {
  const current = shelfPages.get(shelves[index]?.shelf_id);
  if (!current) return;
  yield current[activePage];
  yield current[activePage + 1];
  yield current[activePage - 1];
  // Single-set shelves are complete after the landing pass.
  const multi = [];
  for (const { shelf_id: id } of byDistance(shelves, index)) {
    const pages = shelfPages.get(id);
    if (pages.length > 1) multi.push(pages);
    yield landing(pages, remembered?.[id]);
  }
  for (const pages of multi) yield* pages;
}

// Only an actual Up/Down move predicts another shelf. A click can be
// followed by an immediate turn to the next set of the selected shelf.
export function railPosterPages(shelves, shelfPages, index, step, remembered) {
  return [0, step, 2 * step, -step].map((offset) => {
    const shelf = shelves[index + offset];
    return shelf && landing(shelfPages.get(shelf.shelf_id), remembered?.[shelf.shelf_id]);
  });
}
