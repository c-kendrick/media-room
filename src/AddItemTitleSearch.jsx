import { useEffect, useId, useRef, useState } from 'react';
import { ChevronRight, Clapperboard, Search, X } from 'lucide-react';
import { loadScreenTitle, searchScreenTitles } from './media-write.js';

export function useAddItemTitleSearch(accessToken, onMatch) {
  const [panel, setPanel] = useState(null);
  const version = useRef(0);
  useEffect(() => () => { version.current += 1; }, [accessToken]);

  const dismiss = () => {
    version.current += 1;
    setPanel(null);
  };

  const search = async (title) => {
    const request = ++version.current;
    setPanel({ searching: true, matches: [], error: '' });
    try {
      if (title.trim().length > 300) throw new Error('Enter a title of up to 300 characters.');
      const { matches } = await searchScreenTitles(accessToken, title);
      if (!Array.isArray(matches)) throw new Error('Title search could not be completed.');
      if (request === version.current) setPanel({ matches, error: '' });
    } catch (error) {
      if (request === version.current) setPanel({ matches: [], error: error.message || 'Title search could not be completed.' });
    }
  };

  const choose = async (candidate) => {
    const request = ++version.current;
    setPanel((current) => ({ ...current, loading: candidate, error: '' }));
    try {
      const { match } = await loadScreenTitle(accessToken, candidate);
      if (match?.type !== candidate.type || match?.tmdb_id !== candidate.tmdb_id) {
        throw new Error('Details did not match the selected title. Try again.');
      }
      if (request === version.current) {
        onMatch({ ...match, year: match.year ?? candidate.year, poster_url: match.poster_url || candidate.poster_url });
        dismiss();
        return true;
      }
    } catch (error) {
      if (request === version.current) {
        setPanel((current) => ({ ...current, loading: null, error: error.message || 'Details could not be loaded. Try again.' }));
      }
    }
  };

  return { panel, search, choose, dismiss };
}

function TitleArtwork({ poster }) {
  const compactPoster = poster?.replace('https://image.tmdb.org/t/p/w780/', 'https://image.tmdb.org/t/p/w92/');
  return <span className="add-title-artwork" aria-hidden="true">
    <Clapperboard size={16} />
    {compactPoster && <img key={compactPoster} src={compactPoster} alt="" loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />}
  </span>;
}

function TitleSummary({ match, distinguishing = false }) {
  return <span className="add-title-summary">
    <strong>{match.title}</strong>
    <span>{match.year || 'Year unknown'} · {match.type === 'film' ? 'Film' : 'Television'}</span>
    {distinguishing && match.original_title && <small>{match.original_title}</small>}
    {distinguishing && match.overview && <small className="add-title-overview">{match.overview}</small>}
  </span>;
}

export function AddItemTitleSearch({ title, onNameChange, placeholder, saving, lookup, selected, poster, onClear }) {
  const inputId = useId();
  const panelId = useId();
  const input = useRef(null);
  const { panel, search, choose, dismiss } = lookup;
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
        <strong>Search results</strong>
        <button type="button" className="quiet-button" aria-label="Dismiss search results" onClick={() => { dismiss(); input.current?.focus(); }}><X size={15} /></button>
      </div>
      {panel.searching && <p role="status">Searching for films and television…</p>}
      {panel.loading && <p role="status">Loading details for {panel.loading.title}…</p>}
      {panel.error && <p role="alert">{panel.error}</p>}
      {!panel.searching && !panel.error && panel.matches.length === 0 && <p role="status">No matching films or television shows found.</p>}
      {panel.matches.length > 0 && <ul>
        {panel.matches.map((match) => <li key={match.type + ':' + match.tmdb_id}>
          <button type="button" className="add-title-result" disabled={panel.loading === match || saving} onClick={async (event) => {
            const button = event.currentTarget;
            if (await choose(match) && (document.activeElement === button || document.activeElement === document.body)) {
              input.current?.focus({ preventScroll: true });
            }
          }}>
            <TitleArtwork poster={match.poster_url} />
            <TitleSummary match={match} distinguishing />
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </li>)}
      </ul>}
    </section>}
    {selected && <div className="add-title-selected" aria-label="Selected title">
      <TitleArtwork poster={poster} />
      <TitleSummary match={selected} />
      <button type="button" className="button quiet-button" disabled={saving} onClick={() => { onClear(); input.current?.focus(); }}>Clear match</button>
    </div>}
  </div>;
}
