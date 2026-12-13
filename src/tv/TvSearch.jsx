import { memo, useDeferredValue, useMemo, useState } from 'react';
import { ChevronLeft, Search, SlidersHorizontal } from 'lucide-react';
import { OWNERSHIP_FILTER_OPTIONS } from '../ownership-filter.js';
import { STAR_RATING_STEPS } from '../star-rating.js';
import { matchesMediaFacets } from '../media-search.js';
import { canonicalSets } from '../shelf-order.js';

export const searchFocusId = (item) => `result:${item.item_id}`;

// Filtering creates new arrays even when every item in a row is unchanged.
// Keep the real buttons, image observers and metadata mounted for those rows.
const SearchRow = memo(function SearchRow({ row, renderPoster, onOpen }) {
  return <div className="tv-results-row">
    {row.map((item) => renderPoster(item, searchFocusId(item), () => onOpen(item.item_id)))}
  </div>;
}, (prev, next) => prev.renderPoster === next.renderPoster && prev.onOpen === next.onOpen
  && prev.row.length === next.row.length && prev.row.every((item, index) => item === next.row[index]));

function facetOptions(items, shelves, mainWatchlist, getTags) {
  const options = (values) => [...new Set(values)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((value) => [value, value]);
  return [
    ['shelf', 'Shelves', shelves.map((shelf) => [shelf.shelf_id, shelf.ownerName ? `${shelf.ownerName} · ${shelf.name}` : shelf.name])],
    ['type', 'Media type', [['film', 'Film'], ['television', 'Television'], ['book', 'Book'], ['game', 'Video game'], ['other', 'Other']].filter(([type]) => items.some((item) => item.type === type))],
    ['rating', 'Rating', STAR_RATING_STEPS.map((rating) => [String(rating), `${rating} ${rating === 1 ? 'star' : 'stars'}`])],
    ['ownership', 'Ownership', OWNERSHIP_FILTER_OPTIONS],
    ['format', 'Formats and platforms', options(items.flatMap(getTags))],
    ['genre', 'Genres', options(items.flatMap((item) => item.genres || []))],
    ...(mainWatchlist ? [['interest', 'Interest', [['1', '1 Stamp'], ['2', '2 People'], ['3', '3 People'], ['4', '4+ People']]]] : []),
  ].filter(([, , values]) => values.length);
}

export function TvSearch({ content, options, advanced, modalOpen, filter, onSelect, onBack, ...search }) {
  // The picker owns the immediate selection. Only the inert preview may lag
  // behind it. Closing the picker always publishes the latest choices.
  const [filters, setFilters] = useState({});
  const preview = useDeferredValue(filters);
  return <>
    <div className="tv-search-layer" ref={content} inert={advanced || modalOpen}>
      <SearchContents {...search} filters={advanced ? preview : filters} setFilters={setFilters} />
    </div>
    {advanced && <div className="tv-panel-layer" ref={options}>
      <TvFilterPicker data={search.data} items={search.items} getTags={search.getTags}
        filters={filters} setFilters={setFilters} filter={filter} onSelect={onSelect} onBack={onBack} />
    </div>}
  </>;
}

const SearchContents = memo(function SearchContents({ data, items, query, setQuery, filters, setFilters, editing, setEditing, loading,
  onClose, onAdvanced, onFocusId, onOpen, getSearchText, getTags, renderPoster }) {
  const queryText = query.trim().toLowerCase();
  const filterCount = Object.values(filters).reduce((sum, values) => sum + values.length, 0);
  const searching = Boolean(queryText);
  const searchText = useMemo(() => searching ? items.map((item) => getSearchText(item)) : null,
    [items, getSearchText, searching]);
  const seen = new Set();
  const results = queryText || filterCount ? items.filter((item, index) => {
    const id = item.database_id || item.item_id;
    if (seen.has(id) || (queryText && !searchText[index].includes(queryText)) || !matchesMediaFacets(item, filters, getTags)) return false;
    seen.add(id);
    return true;
  }) : [];

  const beginEditing = (event) => {
    event.currentTarget.readOnly = false;
    setEditing(true);
  };

  return <div className="tv-search">
    <header className="tv-search-header">
      <button className="tv-quiet" data-tv-focus="search:back" onClick={onClose}><ChevronLeft />Collection</button>
      <h1>Search <span>{data.collectionTitle}</span></h1>
    </header>
    <form className="tv-search-fields" onSubmit={(event) => {
      event.preventDefault();
      setEditing(false);
      onFocusId(results.length ? searchFocusId(results[0]) : 'search:advanced');
    }}>
      <label className="tv-search-entry"><Search aria-hidden="true" /><input
        data-tv-focus="search:input" aria-label="Search titles and details" placeholder="Title, director, genre…"
        type="search" inputMode="search" value={query} readOnly={!editing} autoComplete="off"
        onChange={(event) => setQuery(event.target.value)}
        onClick={beginEditing}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !editing) {
            event.preventDefault();
            beginEditing(event);
            event.currentTarget.focus();
          }
        }}
      /></label>
      <button type="button" className="tv-quiet" data-tv-focus="search:advanced" onClick={onAdvanced}>
        <SlidersHorizontal />Advanced Search{filterCount > 0 && <small>{filterCount}</small>}
      </button>
    </form>
    <div className="tv-search-results" data-tv-scroll aria-busy={loading}>
      {results.length > 0 && <div className="tv-results-grid">
        {canonicalSets(results).map((row) => (
          <SearchRow key={row[0].item_id} row={row} renderPoster={renderPoster} onOpen={onOpen} />
        ))}
      </div>}
      {!results.length && <div className="tv-empty" role="status">
        <p>{loading ? 'Searching the collection…' : queryText || filterCount ? 'No matching items.' : 'Search by title or use filters to explore the collection.'}</p>
        {filterCount > 0 && <button className="tv-quiet" data-tv-focus="search:clear" onClick={() => { setFilters({}); onFocusId('search:input'); }}>Clear filters</button>}
      </div>}
    </div>
  </div>;
});

const TvFilterPicker = memo(function TvFilterPicker({ data, items, getTags, filters, setFilters, filter, onSelect, onBack }) {
  const groups = useMemo(() => facetOptions(items, (data.mediaShelves || []).filter((shelf) => !shelf.deleted_at),
    data.mainWatchlist, getTags), [items, data.mediaShelves, data.mainWatchlist, getTags]);
  const current = groups.find(([key]) => key === filter);
  return <section className="tv-panel" aria-labelledby="tv-filter-title">
    <header><h2 id="tv-filter-title">{current?.[1] || 'Advanced Search'}</h2>
      <button className="tv-quiet" data-tv-focus="panel:back" onClick={onBack}><ChevronLeft />Back</button>
    </header>
    <div className="tv-option-list" data-tv-scroll>
      {current ? current[2].map(([id, name], index) => {
        const selected = (filters[filter] || []).includes(id);
        return <button className="tv-option" data-tv-focus={`panel:option:${index}`} aria-pressed={selected} key={id} onClick={() => {
          const values = filters[filter] || [];
          setFilters({ ...filters, [filter]: selected ? values.filter((value) => value !== id) : [...values, id] });
        }}>{name}</button>;
      }) : groups.map(([key, name]) => <button className="tv-option" data-tv-focus={`panel:group:${key}`} key={key} onClick={() => onSelect(key)}>
        {name}{filters[key]?.length > 0 && <small>{filters[key].length} selected</small>}
      </button>)}
    </div>
    {!current && <button className="tv-quiet" data-tv-focus="panel:clear" onClick={() => setFilters({})}>Clear filters</button>}
  </section>;
});
