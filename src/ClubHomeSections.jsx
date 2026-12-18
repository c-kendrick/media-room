import { useEffect, useRef, useState } from 'react';
import { BookOpen, Film, Gamepad2, Plus, Search, Star, X } from 'lucide-react';
import { supabaseRpc } from './supabase.js';
import { rotatedClubMemberIds, sydneyCalendarDay } from './home-update.js';
import { CLUB_ACTIVITY, CLUB_FAVOURITES } from './club-home.js';

const PAGE_SIZE = 24;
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
  return <section id={section.id} className="club-home-section" aria-labelledby={section.id + '-title'}>
    <div className="home-accent-bar" aria-hidden="true" />
    <h2 id={section.id + '-title'}>{section.label}</h2>
    {children}
  </section>;
}

export function ClubActivity({ scope, onOpen, Poster, posterUrl }) {
  const [entries, setEntries] = useState([]);
  const [status, setStatus] = useState('loading');
  const [more, setMore] = useState(false);
  const requestState = useRef({ busy: false, version: 0 });
  const feed = useRef(null);
  const sentinel = useRef(null);

  const load = async (initial = false) => {
    const state = requestState.current;
    if (state.busy) return;
    const version = ++state.version;
    state.busy = true;
    setStatus('loading');
    const last = initial ? null : entries.at(-1);
    try {
      const page = await request('get_club_activity', scope, last ? {
        before_day: last.occurred_on, before_recorded_at: last.recorded_at, before_id: last.id,
      } : {});
      if (version !== state.version) return;
      setEntries((existing) => initial ? page : [...existing, ...page]);
      setMore(page.length === PAGE_SIZE);
      setStatus('ready');
    } catch {
      if (version === state.version) setStatus('error');
    } finally {
      if (version === state.version) state.busy = false;
    }
  };

  useEffect(() => {
    void load(true);
    return () => { requestState.current.version += 1; requestState.current.busy = false; };
  }, []);

  useEffect(() => {
    if (!more || status !== 'ready' || !sentinel.current || !('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) void load();
    }, { root: feed.current, rootMargin: '160px' });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [entries, more, status]);

  return <ClubSection section={CLUB_ACTIVITY}>
    <div className="club-activity-feed" ref={feed} tabIndex={0} role="region" aria-label="Club activity feed" aria-busy={status === 'loading'}>
      <ol className="club-activity-grid">
        {entries.map((entry) => {
          const logged = new Date(entry.recorded_at);
          const recordedSeparately = entry.activity_type !== 'media_added' && entry.occurred_on !== sydneyCalendarDay(logged);
          return <li key={entry.id}>
            <button type="button" className="club-activity-card" onClick={() => onOpen(entry.media)}>
              <Artwork media={entry.media} Poster={Poster} posterUrl={posterUrl} />
              <span className="club-activity-copy">
                <strong>{entry.media.title}</strong>
                <span>{entry.member_name} · {actions[entry.activity_type]}</span>
                <small>{mediaTypes[entry.media.type]} · {entry.activity_type === 'media_added'
                  ? <time dateTime={entry.recorded_at}>{recordedDate.format(logged)}</time>
                  : <time dateTime={entry.occurred_on}>{dateLabel(entry.occurred_on)}</time>}</small>
                {recordedSeparately && <small>Recorded <time dateTime={entry.recorded_at}>{recordedDate.format(logged)}</time></small>}
              </span>
            </button>
          </li>;
        })}
      </ol>
      <div className="club-feed-footer" ref={sentinel}>
        {status === 'loading' && <span role="status">Loading club activity…</span>}
        {status === 'error' && <button type="button" onClick={() => void load(!entries.length)}>Retry loading club activity</button>}
        {status === 'ready' && !entries.length && <p>No club activity recorded yet.</p>}
        {status === 'ready' && more && <button type="button" onClick={() => void load()}>Load older activity</button>}
      </div>
    </div>
  </ClubSection>;
}

function FavouritePicker({ scope, onChoose, onClose, Poster, posterUrl }) {
  const dialog = useRef(null);
  const [query, setQuery] = useState('');
  const [result, setResult] = useState({ query: null, items: [], more: false });
  const [paging, setPaging] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const requestVersion = useRef(0);
  const active = useRef(true);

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
    const timer = setTimeout(async () => {
      try {
        const items = await request('club_favourite_choices', scope, { title_query: query });
        if (active.current && version === requestVersion.current) setResult({ query, items, more: items.length === PAGE_SIZE });
      } catch {
        if (active.current && version === requestVersion.current) setError('Your collection could not be loaded.');
      }
    }, 200);
    return () => { clearTimeout(timer); requestVersion.current += 1; };
  }, [query, retry]);

  const showMore = async () => {
    if (paging) return;
    const version = requestVersion.current;
    setPaging(true);
    setError('');
    try {
      const items = await request('club_favourite_choices', scope, { title_query: query, page_offset: result.items.length });
      if (active.current && version === requestVersion.current) {
        setResult({ query, items: [...result.items, ...items], more: items.length === PAGE_SIZE });
      }
    } catch {
      if (active.current && version === requestVersion.current) setError('The next page could not be loaded.');
    } finally {
      if (active.current && version === requestVersion.current) setPaging(false);
    }
  };
  const choose = async (media) => {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const chosen = await request('set_club_favourite', scope, { target_media_id: media.id });
      if (active.current) onChoose(chosen);
    } catch {
      if (active.current) { setSaving(false); setError('Your favourite could not be saved. Try again.'); }
    }
  };
  const current = result.query === query;
  return <dialog ref={dialog} className="account-dialog club-favourite-picker" aria-labelledby="club-picker-title"
    onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}>
    <div className="home-accent-bar" aria-hidden="true" />
    <button type="button" className="close" aria-label="Close favourite picker" disabled={saving} onClick={onClose}><X /></button>
    <h2 id="club-picker-title">Choose your favourite</h2>
    <label className="media-search"><Search size={16} /><input autoFocus type="search" aria-label="Search your collection"
      value={query} maxLength={120} disabled={saving} onChange={(event) => setQuery(event.target.value)} placeholder="Search your collection…" /></label>
    {error && <p role="alert">{error} {!current && <button type="button" onClick={() => setRetry((count) => count + 1)}>Retry</button>}</p>}
    {!current && !error && <p role="status">Loading your collection…</p>}
    {current && !result.items.length && <p>No matching titles in your collection.</p>}
    {current && <ul className="club-favourite-choices">
      {result.items.map((media) => <li key={media.id}><button type="button" disabled={saving} onClick={() => void choose(media)}>
        <Artwork media={media} Poster={Poster} posterUrl={posterUrl} />
        <span><strong>{media.title}</strong><small>{mediaTypes[media.type]}{media.year ? ' · ' + media.year : ''}</small></span>
      </button></li>)}
    </ul>}
    {current && result.more && <button type="button" className="button quiet-button" disabled={paging || saving} onClick={() => void showMore()}>
      {paging ? 'Loading…' : 'Load more titles'}</button>}
  </dialog>;
}

export function ClubFavourites({ scope, day, viewerId, onOpen, Poster, posterUrl }) {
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
        const contents = <>{media ? <Artwork media={media} Poster={Poster} posterUrl={posterUrl} />
          : <span className="club-artwork club-favourite-empty" aria-hidden="true">{own ? <Plus /> : <Star />}</span>}
          <span className="club-favourite-copy"><b>{name}</b>
            <span>{media?.title || (own ? 'Add your favourite' : 'No favourite yet')}</span>
          </span></>;
        return <li key={id}>{own || media
          ? <button type="button" className="club-favourite-card" ref={own ? trigger : undefined}
              aria-label={own && media ? 'Replace your favourite: ' + media.title : undefined}
              onClick={() => own ? setEditing(true) : onOpen(media)}>{contents}</button>
          : <div className="club-favourite-card">{contents}</div>}</li>;
      })}
    </ul>}
    {editing && <FavouritePicker scope={scope} Poster={Poster} posterUrl={posterUrl} onClose={close} onChoose={(media) => {
      setSlots((old) => old.map((slot) => slot.user_id === viewerId ? { ...slot, media } : slot));
      close();
    }} />}
  </ClubSection>;
}
