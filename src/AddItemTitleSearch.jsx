import { useEffect, useId, useRef, useState } from 'react';
import { ChevronRight, Clapperboard, Search, X } from 'lucide-react';
import { getCanonicalTitleForViewer, loadBookTitle, loadScreenTitle, searchBookTitles, searchCanonicalTitles, searchScreenTitles } from './media-write.js';
import { normalizeCanonicalSearchMatch } from './canonical-titles.js';

export function useAddItemTitleSearch(accessToken, onMatch, {
  canonicalEnabled = false,
  canonicalPreview = false,
  targetTypes = null,
  fallbackProvider = null,
  includeViewerState = true,
} = {}) {
  const [panel, setPanel] = useState(null);
  const version = useRef(0);
  useEffect(() => () => { version.current += 1; }, [accessToken]);

  const dismiss = () => {
    version.current += 1;
    setPanel(null);
  };

  const searchProvider = async (title) => {
    const request = ++version.current;
    setPanel({ searching: true, source: fallbackProvider, query: title, matches: [], error: '' });
    try {
      if (title.trim().length > 300) throw new Error('Enter a title of up to 300 characters.');
      const { matches } = fallbackProvider === 'open-library'
        ? await searchBookTitles(accessToken, title, canonicalPreview)
        : await searchScreenTitles(accessToken, title);
      if (!Array.isArray(matches)) throw new Error('Title search could not be completed.');
      if (request === version.current) setPanel({ source: fallbackProvider, query: title, matches, error: '' });
    } catch (error) {
      if (request === version.current) setPanel({ source: fallbackProvider, query: title, matches: [], error: error.message || 'Title search could not be completed.' });
    }
  };

  const search = async (title) => {
    if (!canonicalEnabled) return searchProvider(title);
    const request = ++version.current;
    setPanel({ searching: true, source: 'catalogue', query: title, matches: [], error: '' });
    try {
      if (title.trim().length > 300) throw new Error('Enter a title of up to 300 characters.');
      const rows = await searchCanonicalTitles(accessToken, title, targetTypes, { cataloguePreview: canonicalPreview });
      const catalogueMatches = Array.isArray(rows) ? rows.map(normalizeCanonicalSearchMatch).filter(Boolean) : [];
      if (request !== version.current) return;
      if (catalogueMatches.length > 0 || !fallbackProvider) {
        setPanel({ source: 'catalogue', query: title, matches: catalogueMatches, error: '' });
        return;
      }
      await searchProvider(title);
    } catch (error) {
      if (request === version.current) {
        if (fallbackProvider === 'tmdb') {
          await searchProvider(title);
        } else {
          setPanel({ source: 'catalogue', query: title, matches: [], error: error.message || 'Catalogue search could not be completed.' });
        }
      }
    }
  };

  const choose = async (candidate) => {
    if (candidate?.source === 'catalogue' && candidate.canonical_title_id) {
      onMatch(candidate);
      dismiss();
      return true;
    }
    const request = ++version.current;
    setPanel((current) => ({ ...current, loading: candidate, error: '' }));
    try {
      const bookWorkId = candidate.book_work_id;
      const { match } = bookWorkId
        ? await loadBookTitle(accessToken, bookWorkId, canonicalPreview)
        : await loadScreenTitle(accessToken, candidate);
      if (match?.type !== candidate.type || (bookWorkId
        ? match?.book_work_id !== bookWorkId || !match.canonical_title_id
        : match?.tmdb_id !== candidate.tmdb_id)) {
        throw new Error('Details did not match the selected title. Try again.');
      }
      let viewerContext = null;
      if (canonicalEnabled && (includeViewerState || bookWorkId) && match.canonical_title_id) {
        const contextRequest = getCanonicalTitleForViewer(accessToken, match.canonical_title_id, { cataloguePreview: canonicalPreview });
        viewerContext = bookWorkId ? await contextRequest : await contextRequest.catch(() => null);
      }
      if (request === version.current) {
        const bookMatch = bookWorkId ? normalizeCanonicalSearchMatch(viewerContext) : null;
        if (bookWorkId && bookMatch?.book_work_id !== bookWorkId) {
          throw new Error('The catalogue did not return the selected work. Try again.');
        }
        onMatch(bookMatch ? { ...bookMatch, source: 'open-library' } : {
          ...match,
          year: match.year ?? candidate.year,
          poster_url: match.poster_url || candidate.poster_url,
          ...(viewerContext ? {
            viewer_has_version: Boolean(viewerContext.viewer_has_version),
            viewer_entry_count: Number(viewerContext.viewer_entry_count) || 0,
            viewer_details: viewerContext.viewer_details || null,
          } : {}),
        });
        dismiss();
        return true;
      }
    } catch (error) {
      if (request === version.current) {
        setPanel((current) => ({ ...current, loading: null, error: error.message || 'Details could not be loaded. Try again.' }));
      }
    }
  };

  return { panel, search, searchProvider, choose, dismiss, fallbackProvider };
}

function TitleArtwork({ poster }) {
  const compactPoster = poster?.replace('https://image.tmdb.org/t/p/w780/', 'https://image.tmdb.org/t/p/w92/');
  return <span className="add-title-artwork" aria-hidden="true">
    <Clapperboard size={16} />
    {compactPoster && <img key={compactPoster} src={compactPoster} alt="" loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />}
  </span>;
}

const TYPE_LABELS = { film: 'Film', television: 'Television', book: 'Book', game: 'Video game', other: 'Other' };

function TitleSummary({ match, distinguishing = false, showViewerState = true }) {
  const inCollection = showViewerState && match.viewer_has_version;
  return <span className="add-title-summary">
    <strong>
      {match.title}
      {inCollection && <span className="add-title-badge">In your collection</span>}
    </strong>
    <span>
      {match.year || 'Year unknown'} · {TYPE_LABELS[match.type] || match.type}
      {match.source === 'catalogue' && ' · Catalogue'}
      {match.type === 'book' && match.creator && ` · ${match.creator}`}
    </span>
    {distinguishing && match.original_title && <small>{match.original_title}</small>}
    {distinguishing && match.overview && <small className="add-title-overview">{match.overview}</small>}
  </span>;
}

export function AddItemTitleSearch({
  title, onNameChange, placeholder, saving, lookup, selected, poster, onClear,
  showViewerState = true,
}) {
  const inputId = useId();
  const panelId = useId();
  const input = useRef(null);
  const { panel, search, searchProvider, choose, dismiss, fallbackProvider } = lookup;
  const searchDisabled = saving || !title.trim() || panel?.searching;
  const searchTitle = () => {
    if (!searchDisabled) void search(title);
  };
  return <div className="required-media-title">
    <label className="required-media-name" htmlFor={inputId}>Name <span className="required-media-flag" aria-hidden="true">Required</span></label>
    <div className="add-title-search-row">
      <input id={inputId} ref={input} value={title} onChange={(event) => onNameChange(event.target.value)} placeholder={placeholder} required
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          if (!event.repeat) searchTitle();
        }} />
      <button type="button" className="button quiet-button add-title-search-button" aria-expanded={Boolean(panel)}
        aria-controls={panel ? panelId : undefined} disabled={searchDisabled} onClick={searchTitle}>
        <Search size={15} aria-hidden="true" />Search
      </button>
    </div>
    {panel && <section id={panelId} className="add-title-results" aria-label="Title search results">
      <div className="add-title-panel-heading">
        <strong>{panel.source === 'catalogue' ? 'Catalogue results' : 'Search results'}</strong>
        <button type="button" className="quiet-button" aria-label="Dismiss search results" onClick={() => { dismiss(); input.current?.focus(); }}><X size={15} /></button>
      </div>
      {panel.searching && <p role="status">{panel.source === 'catalogue' ? 'Searching catalogue…' : panel.source === 'open-library' ? 'Searching Open Library…' : 'Searching for films and television…'}</p>}
      {panel.loading && <p role="status">Loading details for {panel.loading.title}…</p>}
      {panel.error && <p role="alert">{panel.error}</p>}
      {!panel.searching && !panel.error && panel.matches.length === 0 && <p role="status">{panel.source === 'catalogue' ? 'No matching catalogue titles found.' : panel.source === 'open-library' ? 'No matching Open Library works found.' : 'No matching films or television shows found.'}</p>}
      {panel.matches.length > 0 && <ul>
        {panel.matches.map((match) => <li key={match.canonical_title_id ? `catalogue:${match.canonical_title_id}` : `${match.type}:${match.book_work_id || match.tmdb_id}`}>
          <button type="button" className="add-title-result" disabled={panel.loading === match || saving} onClick={async (event) => {
            const button = event.currentTarget;
            if (await choose(match) && (document.activeElement === button || document.activeElement === document.body)) {
              input.current?.focus({ preventScroll: true });
            }
          }}>
            <TitleArtwork poster={match.poster_url} />
            <TitleSummary match={match} distinguishing showViewerState={showViewerState} />
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </li>)}
      </ul>}
      {!panel.searching && panel.source === 'catalogue' && fallbackProvider && <div className="add-title-fallback-row">
        <button type="button" className="text-button" disabled={saving || !panel.query?.trim()} onClick={() => void searchProvider(panel.query)}>{fallbackProvider === 'open-library' ? 'Search Open Library instead' : 'Search TMDB instead'}</button>
      </div>}
    </section>}
    {selected && <div className="add-title-selected" aria-label="Selected title">
      <TitleArtwork poster={poster} />
      <TitleSummary match={selected} showViewerState={showViewerState} />
      <button type="button" className="button quiet-button" disabled={saving} onClick={() => { onClear(); input.current?.focus(); }}>Clear match</button>
    </div>}
  </div>;
}
