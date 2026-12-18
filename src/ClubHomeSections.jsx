import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Check, ChevronDown, ChevronUp, Film, Gamepad2, Pencil, Plus, Search, Star, X } from 'lucide-react';
import { supabaseRpc } from './supabase.js';
import { rotatedClubMemberIds, sydneyCalendarDay } from './home-update.js';
import { CLUB_ACTIVITY, CLUB_FAVOURITES } from './club-home.js';

const PAGE_SIZE = 24;
const ACTIVITY_LIMIT = 50;
const ACTIVITY_ROWS = 4;
const NARROW_ACTIVITY = '(max-width: 760px)';
const actions = {
  media_added: 'Added to collection', watched: 'Watched', rewatched: 'Rewatched',
  reading_started: 'Started reading', reading_finished: 'Finished reading', reread: 'Reread',
  playing_started: 'Started playing', played: 'Played', completed: 'Completed', replayed: 'Replayed',
};
const mediaTypes = { film: 'Film', television: 'TV', book: 'Book', game: 'Video game' };
const activityDate = new Intl.DateTimeFormat('en-AU', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
});
const recordedDate = new Intl.DateTimeFormat('en-AU', {
  day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Australia/Sydney',
});

const dateLabel = (day) => activityDate.format(new Date(day + 'T00:00:00Z'));
const request = (rpc, scope, args = {}) => supabaseRpc(rpc, {
  target_club_id: scope.clubId, device_preview: scope.preview, ...args,
}, { accessToken: scope.token, fresh: true });

function Artwork({ media, Poster, posterUrl }) {
  const Icon = media.type === 'book' ? BookOpen : media.type === 'game' ? Gamepad2 : Film;
  return <span className="club-artwork" aria-hidden="true">
    <Icon size={26} />
    {media.poster_url && <Poster key={media.poster_url} src={posterUrl(media.poster_url)} alt="" onError={(event) => { event.currentTarget.hidden = true; }} />}
  </span>;
}

function ClubSection({ section, children }) {
  return <section id={section.id} className="media-shelf fixed-set-shelf main-watchlist-shelf club-home-section" aria-labelledby={section.id + '-title'}>
    <div className="shelf-head"><div className="shelf-title"><span className="shelf-heading-copy">
      <h2 id={section.id + '-title'}>{section.label}</h2>
    </span></div></div>
    {children}
  </section>;
}

const EMPTY_ACTIVITY = Object.freeze({ entries: [], status: 'loading' });

export function useClubActivityFeed({ clubId, preview, token, revision }) {
  const scope = useMemo(() => ({ clubId, preview, token }), [clubId, preview, token]);
  const [result, setResult] = useState(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!clubId || !token) return;
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (document.hidden || pending) return;
      pending = true;
      setResult((old) => ({ scope, entries: old?.scope === scope ? old.entries : [], status: 'loading' }));
      try {
        const entries = await request('get_club_activity', scope);
        if (active) setResult({ scope, entries: entries.slice(0, ACTIVITY_LIMIT), status: 'ready' });
      } catch {
        if (active) setResult({ scope, entries: [], status: 'error' });
      } finally {
        pending = false;
      }
    };
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [scope, revision, retry]);

  return { ...(result?.scope === scope ? result : EMPTY_ACTIVITY), reload: () => setRetry((attempt) => attempt + 1) };
}

export function ClubActivity({ activity, onOpen, Poster, posterUrl }) {
  const { entries, status, reload } = activity;
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW_ACTIVITY).matches);
  const [start, setStart] = useState(0);
  const pageSize = ACTIVITY_ROWS * (narrow ? 1 : 2);
  const lastPage = Math.max(0, Math.ceil(entries.length / pageSize) - 1);
  const page = Math.min(Math.floor(start / pageSize), lastPage);
  const first = page * pageSize;
  const visible = entries.slice(first, first + pageSize);
  const full = entries.length >= pageSize;

  useEffect(() => {
    const query = window.matchMedia(NARROW_ACTIVITY);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  return <ClubSection section={CLUB_ACTIVITY}>
    <div className={full ? 'club-activity-layout is-full' : 'club-activity-layout'}>
      <div className="club-activity-nav" role="group" aria-label="Club activity navigation">
        <button type="button" aria-label="Newer activity" aria-controls="club-activity-feed"
          disabled={page === 0} onClick={() => setStart((page - 1) * pageSize)}><ChevronUp aria-hidden="true" /></button>
        <button type="button" aria-label="Older activity" aria-controls="club-activity-feed"
          disabled={page >= lastPage} onClick={() => setStart((page + 1) * pageSize)}><ChevronDown aria-hidden="true" /></button>
      </div>
      <div id="club-activity-feed" className="club-activity-feed" role="region" aria-label="Club activity feed" aria-busy={status === 'loading'}>
        {entries.length > 0 && <span className="club-activity-position" role="status">
          Showing activity {first + 1}–{first + visible.length} of {entries.length}
        </span>}
        <ol className="club-activity-grid" start={first + 1}>
          {visible.map((entry) => {
            const logged = new Date(entry.recorded_at);
            const recordedSeparately = entry.activity_type !== 'media_added' && entry.occurred_on && entry.occurred_on !== sydneyCalendarDay(logged);
            return <li key={entry.id}>
              <button type="button" className="club-activity-card" onClick={() => onOpen(entry.media)}>
                <Artwork media={entry.media} Poster={Poster} posterUrl={posterUrl} />
                <span className="club-activity-copy">
                  <strong>{entry.media.title}</strong>
                  <span>{entry.member_name} · {actions[entry.activity_type]}</span>
                  <small>{mediaTypes[entry.media.type]} · {entry.activity_type === 'media_added' || !entry.occurred_on
                    ? <>{!entry.occurred_on && 'Recorded '}<time dateTime={entry.recorded_at}>{recordedDate.format(logged)}</time></>
                    : <time dateTime={entry.occurred_on}>{dateLabel(entry.occurred_on)}</time>}</small>
                  {recordedSeparately && <small>Recorded <time dateTime={entry.recorded_at}>{recordedDate.format(logged)}</time></small>}
                </span>
              </button>
            </li>;
          })}
        </ol>
        <div className="club-feed-footer">
          {status === 'loading' && !entries.length && <span role="status">Loading club activity…</span>}
          {status === 'ready' && !entries.length && <p>No club activity recorded yet.</p>}
          {status === 'error' && <button type="button" onClick={reload}>Retry loading club activity</button>}
        </div>
      </div>
    </div>
  </ClubSection>;
}

function FavouritePicker({ scope, currentFavourite, onChoose, onClose, renderChoice }) {
  const dialog = useRef(null);
  const grid = useRef(null);
  const [library, setLibrary] = useState('');
  const [shelf, setShelf] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('title');
  const [selected, setSelected] = useState(currentFavourite || null);
  const [result, setResult] = useState({ key: null, items: [], total: 0 });
  const [options, setOptions] = useState({ libraries: [], shelves: [] });
  const [paging, setPaging] = useState(false);
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const requestVersion = useRef(0);
  const active = useRef(true);
  const key = JSON.stringify([library, shelf, query, sort, retry]);
  const requestPage = (offset = 0) => request('browse_club_favourite_choices', scope, {
    target_library_id: library || null, target_shelf_id: shelf || null,
    title_query: query, sort_by: sort, page_offset: offset,
  });

  useEffect(() => {
    active.current = true;
    const element = dialog.current;
    element.showModal();
    return () => { active.current = false; element.close(); };
  }, []);

  useEffect(() => {
    const version = ++requestVersion.current;
    setError('');
    setPaging(false);
    if (grid.current) grid.current.scrollTop = 0;
    const timer = setTimeout(async () => {
      try {
        const { items, total, libraries, shelves } = await requestPage();
        if (active.current && version === requestVersion.current) {
          setOptions({ libraries, shelves });
          setResult({ key, items, total });
        }
      } catch {
        if (active.current && version === requestVersion.current) setError('Your collection could not be loaded.');
      }
    }, query ? 180 : 0);
    return () => { clearTimeout(timer); requestVersion.current += 1; };
  }, [key]);

  const showMore = async () => {
    if (paging) return;
    const version = requestVersion.current;
    setPaging(true);
    setError('');
    try {
      const { items, total } = await requestPage(result.items.length);
      if (active.current && version === requestVersion.current) {
        setResult({ key, items: [...result.items, ...items], total });
      }
    } catch {
      if (active.current && version === requestVersion.current) setError('More titles could not be loaded.');
    } finally {
      if (active.current && version === requestVersion.current) setPaging(false);
    }
  };

  const confirm = async () => {
    if (saving || !selected) return;
    if (selected.id === currentFavourite?.id) { onClose(); return; }
    setSaving(true);
    setSaveError('');
    try {
      const chosen = await request('set_club_favourite', scope, { target_media_id: selected.id });
      if (active.current) onChoose(chosen);
    } catch {
      if (active.current) { setSaving(false); setSaveError('Your favourite could not be saved. Try again.'); }
    }
  };
  const current = result.key === key;
  const shelves = options.shelves.filter((option) => !library || option.library_id === library);
  const libraryNames = new Map(options.libraries.map(({ id, name }) => [id, name]));

  return <dialog ref={dialog} className="club-favourite-picker" aria-labelledby="club-picker-title"
    onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}>
    <div className="club-picker-layout">
      <header className="club-picker-heading">
        <button type="button" className="close" aria-label="Close favourite picker" disabled={saving} onClick={onClose}><X /></button>
        <h2 id="club-picker-title">Choose your favourite</h2>
        <fieldset className="club-picker-controls" disabled={saving}>
          <label>Library<select aria-label="Library" value={library} onChange={(event) => { setLibrary(event.target.value); setShelf(''); }}>
            <option value="">All Media</option>
            {options.libraries.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          <label>Shelf<select aria-label="Shelf" value={shelf} onChange={(event) => setShelf(event.target.value)}>
            <option value="">All Shelves</option>
            {shelves.map(({ id, library_id, name }) => <option key={id} value={id}>
              {library ? name : libraryNames.get(library_id) + ' · ' + name}
            </option>)}
          </select></label>
          <label>Sort by<select aria-label="Sort by" value={sort} onChange={(event) => setSort(event.target.value)}>
            <option value="title">Alphabetical</option>
            <option value="rating">Highest rated</option>
            <option value="recent">Recently added</option>
            <option value="year">Release year (newest first)</option>
          </select></label>
          <label className="club-picker-search">Search by title
            <span className="media-search"><Search size={16} aria-hidden="true" />
              <input type="search" value={query} maxLength={120} onChange={(event) => setQuery(event.target.value)} placeholder="Find a title…" />
            </span>
          </label>
        </fieldset>
        <p className="club-picker-count" role="status">{current
          ? result.total.toLocaleString('en-AU') + (result.total === 1 ? ' matching title' : ' matching titles')
          : error ? 'Results unavailable' : 'Loading titles…'}</p>
      </header>
      <div ref={grid} className="club-picker-results" aria-busy={(!current && !error) || paging}>
        {error && <p role="alert">{error} {!current && <button type="button" onClick={() => setRetry((count) => count + 1)}>Retry</button>}</p>}
        {current && result.total === 0 && <p>No titles match those filters.</p>}
        {current && <ul className="club-favourite-choices">
          {result.items.map((media) => <li key={media.id}>{renderChoice(media, selected?.id === media.id, () => {
            if (!saving) { setSelected(media); setSaveError(''); }
          })}</li>)}
        </ul>}
        {current && result.items.length < result.total && <button type="button" className="button quiet-button"
          disabled={paging || saving} onClick={() => void showMore()}>{paging ? 'Loading…' : 'Load more titles'}</button>}
      </div>
      <footer className="club-picker-footer">
        <div className="club-picker-selection"><small>Selected favourite</small>
          <strong>{selected?.title || 'Choose a title'}</strong>
          {saveError && <span role="alert">{saveError}</span>}
        </div>
        <button type="button" className="text-button" disabled={saving} onClick={onClose}>Cancel</button>
        <button type="button" className="button" disabled={saving || !selected} onClick={() => void confirm()}>
          <Check size={16} aria-hidden="true" />{saving ? 'Saving…' : 'Confirm Favourite'}
        </button>
      </footer>
    </div>
  </dialog>;
}

export function ClubFavourites({ scope, day, viewerId, onOpen, Poster, posterUrl, renderChoice }) {
  const [slots, setSlots] = useState(null);
  const [error, setError] = useState(false);
  const [editing, setEditing] = useState(false);
  const [retry, setRetry] = useState(0);
  const trigger = useRef(null);
  useEffect(() => {
    let active = true;
    setError(false);
    request('get_club_favourites', scope).then((data) => {
      if (active) setSlots(data);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [retry]);
  const close = () => {
    setEditing(false);
    requestAnimationFrame(() => trigger.current?.isConnected && trigger.current.focus());
  };
  const byId = new Map(slots?.map((slot) => [slot.user_id, slot]));
  const orderedIds = rotatedClubMemberIds(slots?.map(({ user_id }) => user_id) || [], day);

  return <ClubSection section={CLUB_FAVOURITES}>
    {error && <p role="alert">Club favourites could not be loaded. <button type="button" onClick={() => setRetry((count) => count + 1)}>Retry</button></p>}
    {!slots && !error && <p role="status">Loading club favourites…</p>}
    {slots && <ul className="club-favourites-grid">
      {orderedIds.map((id) => {
        const { media, member_name: name } = byId.get(id);
        const own = id === viewerId;
        const information = <span className="club-favourite-copy">
          <b>{name}</b>
          <span>{media?.title || (own ? 'Add Your Favourite' : 'No favourite yet')}</span>
          {own && media && <Pencil className="club-favourite-edit-icon" size={13} aria-hidden="true" />}
        </span>;
        if (!media) {
          const contents = <><span className="club-artwork club-favourite-empty" aria-hidden="true">{own ? <Plus /> : <Star />}</span>
            {information}</>;
          return <li key={id}>{own
            ? <button type="button" className="club-favourite-card" ref={trigger} onClick={() => setEditing(true)}>{contents}</button>
            : <div className="club-favourite-card">{contents}</div>}</li>;
        }
        return <li key={id} className="club-favourite-card">
          <button type="button" className="club-favourite-cover" aria-label={'Open ' + media.title} onClick={() => onOpen(media)}>
            <Artwork media={media} Poster={Poster} posterUrl={posterUrl} />
          </button>
          {own
            ? <button type="button" className="club-favourite-edit" ref={trigger} aria-label={'Replace your favourite: ' + media.title}
                onClick={() => setEditing(true)}>{information}</button>
            : information}
        </li>;
      })}
    </ul>}
    {editing && <FavouritePicker scope={scope} currentFavourite={byId.get(viewerId)?.media} renderChoice={renderChoice} onClose={close} onChoose={(media) => {
      setSlots((old) => old.map((slot) => slot.user_id === viewerId ? { ...slot, media } : slot));
      close();
    }} />}
  </ClubSection>;
}
