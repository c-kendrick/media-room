import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, Play, Settings2, X } from 'lucide-react';
import { supabaseRpc } from './supabase.js';
import { buildWrappedModel, wrappedValue } from './wrapped-model.js';
import { Bars, Columns, Coverage, Donut, GenreTiles, Leaderboard, RatingsHistogram, Timeline, Yearbook } from './WrappedGraphics.jsx';
import { Presentation, ProgrammeHero } from './WrappedPresentation.jsx';
import { clubScenes, distinctTitles, personalScenes, selectArtwork, viewMetric } from './wrapped-programme.js';
import WrappedConfiguration from './WrappedConfiguration.jsx';
import {
  evaluateWrappedSwipe,
  isWrappedMobileSwipeViewport,
  lockWrappedSwipeAxis,
  resolveWrappedSwipeStep,
  shouldIgnoreWrappedSwipeTarget,
} from './wrapped-swipe.js';
import './wrapped-room.css';

const chapters = [
  { id: 'personal', label: 'Your Year' },
  { id: 'club', label: 'The Club’s Year' },
  { id: 'explorer', label: 'Behind the Numbers' },
  { id: 'yearbook', label: 'The Yearbook' },
];

function TitleList({ selection, posterProps, Shelf, onClose }) {
  return <section className="wrapped-title-list" role="dialog" aria-modal="true" aria-label={selection.label}>
    <Shelf label={selection.label} items={selection.titles} onOpen={posterProps.onOpen} viewerId={posterProps.viewerId}
      actions={<button type="button" data-wrapped-focus onClick={onClose} aria-label="Close titles"><X size={20} /></button>} />
  </section>;
}

function ViewingCalendar({ rows, onSelect }) {
  if (!rows.length) return null;
  const days = new Map();
  for (const item of rows) {
    const date = item.logged_on;
    if (!days.has(date)) days.set(date, []);
    days.get(date).push(item);
  }
  return <div className="wrapped-calendar" aria-label="Recorded viewing dates">
    {Array.from({ length: 12 }, (_, index) => {
      const month = index + 1;
      const prefix = '2026-' + String(month).padStart(2, '0');
      const count = new Date(Date.UTC(2026, month, 0)).getUTCDate();
      const name = new Intl.DateTimeFormat('en-AU', { month: 'short', timeZone: 'UTC' }).format(new Date(prefix + '-01T00:00:00Z'));
      return <div className="wrapped-calendar-month" key={prefix}><span>{name}</span>
        {Array.from({ length: count }, (_, at) => {
          const date = prefix + '-' + String(at + 1).padStart(2, '0');
          const titles = days.get(date);
          return titles ? <button key={date} type="button" title={date + ' · ' + titles.length + ' recorded films'}
            aria-label={date + ': ' + titles.length + ' recorded films'} data-intensity={Math.min(3, titles.length)}
            onClick={(event) => onSelect(date, titles, event.currentTarget)} /> : <i key={date} aria-hidden="true" />;
        })}
      </div>;
    })}
  </div>;
}

function metricScope(row, group) {
  if (group === 'reading') return ['catalogue.books', 'history.books'].includes(row.id) || row.id.startsWith('book.');
  if (group === 'gaming') return ['catalogue.games', 'history.games'].includes(row.id) || row.id.startsWith('game.');
  const prefixes = { cinema: ['history'], critics: ['rating'], watchlist: ['watchlist', 'reaction'], collection: ['catalogue'] };
  return (prefixes[group] || []).some((prefix) => row.id.startsWith(prefix + '.'));
}

function Explorer({ model, club, onContinue, showTitles, swipeDirection = null }) {
  const [subjectId, setSubjectId] = useState('club');
  const [group, setGroup] = useState('collection');
  const [sort, setSort] = useState('value');
  const [category, setCategory] = useState('all');
  const [comparisonId, setComparisonId] = useState('catalogue.unique');
  const subject = subjectId === 'personal' ? model.personal : model.people.find((person) => person.id === subjectId);
  const visible = (row) => category === 'all' || row.titles?.some((item) => item.type === category);
  const selectedCategory = (rows) => rows.map((row) => {
    if (category === 'all') return row;
    const titles = row.titles.filter((item) => item.type === category);
    return { ...row, value: titles.length, titles };
  }).filter(visible);
  const metrics = subject ? subject.metrics.filter((row) => metricScope(row, group)) : model.metrics.filter((row) =>
    ({ collection: ['unique', 'records', 'loves', 'explicit_stamps', 'books', 'games'], cinema: ['viewing', 'television', 'viewing.unique', 'runtime'],
      reading: ['books', 'read'], gaming: ['games', 'played'],
      critics: ['pooled_rating', 'member_rating'], watchlist: ['watchlist', 'watchlist.runtime', 'watchlist.virtual', 'watchlist.explicit'] })[group]?.includes(row.id.slice(5)));
  const comparisons = model.people.map((person) => ({ ...viewMetric(person, comparisonId), label: person.name, source: person.id }))
    .sort((a, b) => sort === 'name' ? a.label.localeCompare(b.label) : (b.value ?? -1) - (a.value ?? -1) || a.label.localeCompare(b.label));
  const average = model.averages[comparisonId];
  const histories = (subject ? [subject] : model.people).filter((person) => person.history.length);
  return <div className="wrapped-inner wrapped-explorer" data-swipe-direction={swipeDirection || undefined}>
    <h2 className="wrapped-sr-only">Behind the Numbers</h2>
    <div className="wrapped-explorer-toolbar">
      <div className="wrapped-explorer-topics" role="group" aria-label="Statistic categories">
        {Object.entries({ collection: 'Collections', cinema: 'Film & TV', reading: 'Books', gaming: 'Games', critics: 'Ratings', watchlist: 'Watchlists',
          comparisons: 'Member comparisons' }).map(([id, label]) =>
          <button key={id} type="button" aria-pressed={group === id} onClick={() => setGroup(id)}>{label}</button>)}
      </div>
      {group !== 'comparisons' && <div className="wrapped-controls">
        <label>Edition<select aria-label="Edition" value={subjectId} onChange={(event) => setSubjectId(event.target.value)}>
          <option value="club">{club.name}</option>
          {model.personal && <option value="personal">Your Year</option>}
          {model.people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select></label>
        {group === 'collection' && <label>Chart category<select aria-label="Chart category" value={category} onChange={(event) => setCategory(event.target.value)}>
          <option value="all">All media</option><option value="film">Film</option><option value="television">Television</option>
          <option value="book">Books</option><option value="game">Games</option><option value="other">Other</option>
        </select></label>}
      </div>}
    </div>
    {metrics?.length > 0 && <div className="wrapped-metric-list">{metrics.map((row) => {
      const details = <><span>{row.label}</span><strong>{wrappedValue(row.value, row.unit)}</strong><Coverage coverage={row.coverage} /></>;
      return row.titles.length ? <button key={row.id} type="button" onClick={(event) => showTitles(row.label, row.titles, event.currentTarget)}>{details}</button> : <div key={row.id}>{details}</div>;
    })}</div>}
    {group === 'collection' && <div className="wrapped-chart-grid">
      <section><h3>Media mix</h3><Donut rows={(subject || model).types.filter(visible)} onSelect={showTitles} /></section>
      <section><h3>Release decades</h3><Columns rows={selectedCategory((subject || model).decades)} onSelect={showTitles} /></section>
      <section className="wrapped-genre-card"><h3>Genres</h3><GenreTiles rows={selectedCategory((subject || model).genres)} onSelect={showTitles} /></section>
      {subject && <><section><h3>Authors</h3><Bars rows={selectedCategory(subject.authors)} onSelect={showTitles} /></section><section><h3>Largest shelves</h3><Bars rows={selectedCategory(subject.shelfSizes)} onSelect={showTitles} /></section>
        <section><h3>Largest libraries</h3><Bars rows={selectedCategory(subject.librarySizes)} onSelect={showTitles} /></section>
        <section><h3>Platforms</h3><Bars rows={selectedCategory(subject.platforms)} onSelect={showTitles} /></section>
        <section><h3>Formats</h3><Bars rows={selectedCategory(subject.formats)} onSelect={showTitles} /></section></>}
    </div>}
    {group === 'cinema' && <div className="wrapped-chart-grid">
      <section><h3>Recorded film viewings by year</h3>{histories.length ? histories.map((person) =>
        <div key={person.id}><h4>{person.name}</h4><Timeline rows={person.history} onSelect={showTitles} /></div>)
        : <p>There are no recorded viewing years for this edition.</p>}</section>
      <section><h3>Directors</h3><Bars rows={(subject || model).directors} onSelect={showTitles} /></section>
      {subject && <section><h3>Months with individual dates</h3><p>Available dates on films in the 2026 viewing logs.</p><Bars rows={subject.months} onSelect={showTitles} chronological />
        <ViewingCalendar rows={subject.datedFilms} onSelect={showTitles} /></section>}
      {subject?.filmGenres.length > 0 && <section><h3>Genres in the viewing logs</h3><GenreTiles rows={subject.filmGenres} onSelect={showTitles} /></section>}
      {subject?.extremes.length > 0 && <section><h3>Viewing records</h3><div className="wrapped-extremes">
        {subject.extremes.map(({ label, item, value, unit }) => <button key={label} type="button" onClick={(event) => showTitles(label, [item], event.currentTarget)}>
          <small>{label}</small><b>{item.title}</b><span>{wrappedValue(value, unit)}</span>
        </button>)}</div></section>}
    </div>}
    {group === 'critics' && <div className="wrapped-chart-grid">
      {subject && <section><h3>Rating distribution</h3><RatingsHistogram rows={subject.ratingSpread} onSelect={showTitles} /></section>}
      {subject && <section><h3>2026 viewing ratings</h3><RatingsHistogram rows={subject.viewingRatingSpread} onSelect={showTitles} /></section>}
      <section><h3>Shared ratings</h3><p>At least two members rated each work.</p><Bars rows={model.shared.map(({ item, average, sample }) =>
        ({ label: item.title, value: average, display: wrappedValue(average, 'stars') + ' · ' + sample, titles: [item] }))} onSelect={showTitles} /></section>
    </div>}
    {(group === 'reading' || group === 'gaming') && <div className="wrapped-chart-grid">
      <section><h3>{group === 'reading' ? 'Authors' : 'Platforms'}</h3>
        <Bars rows={(subject || model)[group === 'reading' ? 'authors' : 'platforms']} onSelect={showTitles} /></section>
      <section><h3>{group === 'reading' ? 'Reading logs by member' : 'Play logs by member'}</h3>
        <Leaderboard rows={(subject ? [subject] : model.people).map((person) => ({
          ...viewMetric(person, group === 'reading' ? 'history.books' : 'history.games'), label: person.name, source: person.id,
        }))} average={model.averages[group === 'reading' ? 'history.books' : 'history.games']} onSelect={showTitles} /></section>
    </div>}
    {group === 'watchlist' && <section className="wrapped-watchlist"><h3>Most anticipated in the Topmost Watchlist</h3>
      <p>Interest counts each contributing member once. Priority Stamps are explicit. Virtual Stamps come from shared included watchlists.</p>
      <Bars rows={model.topmost.map((item) => ({ label: item.title, value: item.interest, titles: [item] }))} onSelect={showTitles} />
      {model.topmost.length > 0 && <><h3>Who contributed Interest</h3><Bars rows={model.people.map((person) => {
        const titles = model.topmost.filter((item) => [...item.explicit, ...item.virtual].some((voter) => voter.id === person.id));
        return { label: person.name, value: titles.length, titles };
      })} onSelect={showTitles} /></>}
    </section>}
    {group === 'comparisons' && <>
      <div className="wrapped-controls">
        <label>Statistic<select aria-label="Statistic" value={comparisonId} onChange={(event) => setComparisonId(event.target.value)}>
          {(model.people[0]?.metrics || []).map((row) => <option key={row.id} value={row.id}>{row.label}</option>)}</select></label>
        <label>Sort by<select aria-label="Sort by" value={sort} onChange={(event) => setSort(event.target.value)}>
          <option value="value">Value</option><option value="name">Member name</option></select></label>
      </div>
      <Leaderboard rows={comparisons} average={average} onSelect={showTitles} />
      <h3>How the club overlaps</h3><p>Rating agreement uses an average star gap across at least three shared ratings. Genre overlap compares the sets of recorded genres.</p>
      <div className="wrapped-table-scroll"><table>
        <thead><tr><th scope="col">Pair</th><th scope="col">Catalogue</th><th scope="col">Watchlist</th><th scope="col">Rated titles</th><th scope="col">Rating agreement</th><th scope="col">Genre overlap</th></tr></thead>
        <tbody>{model.comparisons.map((row) => <tr key={row.first + '/' + row.second}>
          <th scope="row">{row.first} / {row.second}</th>
          {[[row.catalogue, 'Shared catalogue'], [row.watchlist, 'Shared watchlist'], [row.ratedInCommon, 'Common ratings']].map(([titles, name]) =>
            <td key={name}>{titles.length ? <button type="button" onClick={(event) => showTitles(name, titles, event.currentTarget)}>{titles.length}</button> : '0'}</td>)}
          <td className="wrapped-overlap">{row.score == null ? 'Insufficient sample' : <>
            <strong>{Math.round(row.score)}%</strong><small>{row.sample} shared ratings</small>
          </>}</td>
          <td className="wrapped-overlap">{row.genreSimilarity == null ? 'Insufficient sample' : <strong>{Math.round(row.genreSimilarity)}%</strong>}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
    <div className="wrapped-explorer-end"><button className="wrapped-gold" type="button" onClick={onContinue}>The Yearbook <ArrowRight size={17} /></button></div>
  </div>;
}

export default function WrappedRoom({ club, viewerId, accessToken, preview, admin, onClose, sample, archive, PosterImage, Shelf, renderDetails }) {
  const root = useRef(null);
  const sampleRequest = useRef(null);
  const scope = useRef(null);
  const shelfTrigger = useRef(null);
  const detailTrigger = useRef(null);
  const swipeGesture = useRef(null);
  const [view, setView] = useState(archive ? 'archive' : 'landing');
  const [editionYear, setEditionYear] = useState(null);
  const [archiveEditions, setArchiveEditions] = useState(null);
  const [positions, setPositions] = useState({ personal: 0, club: 0 });
  const [swipeTransition, setSwipeTransition] = useState(null);
  const [selection, setSelection] = useState(null);
  const [detail, setDetail] = useState(null);
  const [clean, setClean] = useState(false);
  const [result, setResult] = useState(null);
  const [finalizing, setFinalizing] = useState(false);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [configurationChanged, setConfigurationChanged] = useState(false);
  const year = result?.year || editionYear || 2026;
  const historical = result?.historical === true;
  const goBack = sample ? 'Features' : archive ? 'Wrapped Archive' : 'Home';
  const displayClub = { name: result?.clubName || club?.name || 'The Fictional Film Society' };
  const chapter = chapters.find((entry) => entry.id === view);
  const scenes = useMemo(() => result && ({
    personal: personalScenes(result.personal, result.year, result.shared), club: clubScenes(result, displayClub.name),
  }), [result, displayClub.name]);
  const currentScenes = scenes?.[view];
  const position = positions[view];
  const lastScene = position === currentScenes?.length - 1;
  const nextChapter = view === 'personal' ? 'club' : 'explorer';
  const viewerRatings = useMemo(() => new Map(result?.people.find((person) => person.id === result.personal?.id)
    ?.rated.map((item) => [item.work, item.star_rating])), [result]);
  const cover = useMemo(() => selectArtwork(result?.works ?? [], 6), [result]);
  const openChapter = (nextView) => {
    setSwipeTransition(null);
    setView(nextView);
  };
  const changeScene = (index) => {
    setSwipeTransition(null);
    setPositions((all) => ({ ...all, [view]: index }));
    root.current?.scrollTo(0, 0);
  };
  const selectEdition = (nextYear) => {
    setSwipeTransition(null);
    setError(false);
    setFinalizing(false);
    setResult(null);
    setEditionYear(nextYear);
    setView(nextYear == null ? 'archive' : 'landing');
  };
  const closeView = () => {
    if (view === 'landing') {
      if (archive) selectEdition(null);
      else onClose();
      return;
    }
    if (configurationChanged) {
      setConfigurationChanged(false);
      setResult(null);
      setRevision((value) => value + 1);
    }
    setSwipeTransition(null);
    setView('landing');
  };
  const start = () => { setSwipeTransition(null); setPositions({ personal: 0, club: 0 }); setView('personal'); };
  const handleTouchStart = (event) => {
    if (!isWrappedMobileSwipeViewport() || !chapter || !result || clean || selection || detail) {
      swipeGesture.current = null;
      return;
    }
    if (event.touches.length !== 1 || shouldIgnoreWrappedSwipeTarget(event.target, root.current)) {
      swipeGesture.current = null;
      return;
    }
    const touch = event.touches[0];
    swipeGesture.current = {
      startX: touch.clientX,
      startY: touch.clientY,
      lastX: touch.clientX,
      lastY: touch.clientY,
      lockedAxis: null,
      cancelled: false,
    };
  };
  const handleTouchMove = (event) => {
    const gesture = swipeGesture.current;
    if (!gesture || gesture.cancelled) return;
    if (event.touches.length !== 1) {
      gesture.cancelled = true;
      return;
    }
    const touch = event.touches[0];
    gesture.lastX = touch.clientX;
    gesture.lastY = touch.clientY;
    if (gesture.lockedAxis === null) {
      gesture.lockedAxis = lockWrappedSwipeAxis(touch.clientX - gesture.startX, touch.clientY - gesture.startY);
    }
    if (gesture.lockedAxis === 'horizontal' && event.cancelable) {
      event.preventDefault();
    }
  };
  const handleTouchEnd = (event) => {
    const gesture = swipeGesture.current;
    swipeGesture.current = null;
    if (!gesture || gesture.cancelled || gesture.lockedAxis === 'vertical') return;
    if (!chapter || !result || clean || selection || detail) return;
    const touch = event.changedTouches?.[0];
    const endX = touch ? touch.clientX : gesture.lastX;
    const endY = touch ? touch.clientY : gesture.lastY;
    const direction = evaluateWrappedSwipe({
      dx: endX - gesture.startX,
      dy: endY - gesture.startY,
      lockedAxis: gesture.lockedAxis,
    });
    if (!direction) return;
    const step = resolveWrappedSwipeStep({
      view,
      positions,
      sceneCounts: {
        personal: scenes?.personal?.length ?? 0,
        club: scenes?.club?.length ?? 0,
        explorer: 0,
        yearbook: 0,
      },
    }, direction);
    if (!step) return;
    setSwipeTransition((current) => ({ direction, id: (current?.id || 0) + 1 }));
    if (step.position != null) {
      setPositions((all) => ({ ...all, [step.view]: step.position }));
    }
    if (step.view !== view) {
      setView(step.view);
    }
    root.current?.scrollTo(0, 0);
  };
  const handleTouchCancel = () => {
    swipeGesture.current = null;
  };
  const showTitles = (label, titles, trigger) => {
    const works = distinctTitles(titles);
    if (!works.length) return;
    shelfTrigger.current = trigger || document.activeElement;
    setSelection({ label, titles: works });
  };
  const closeTitles = () => setSelection(null);
  const closeDetails = () => setDetail(null);
  const openDetails = (item, trigger) => {
    detailTrigger.current = trigger;
    setDetail({ ...item, archived: historical, editionYear: year, reactionControl: { currentUserId: result?.personal?.id } });
  };
  const posterProps = { PosterImage, onOpen: openDetails, viewerId: result?.personal?.id };

  useEffect(() => {
    const node = root.current;
    if (!node) return undefined;
    node.addEventListener('touchmove', handleTouchMove, { passive: false });
    return () => node.removeEventListener('touchmove', handleTouchMove);
  }, []);

  useEffect(() => {
    if (!archive || editionYear != null) return;
    let active = true;
    supabaseRpc('list_wrapped_archive', { target_club_id: club.id, device_preview: preview }, { accessToken, fresh: true })
      .then((editions) => { if (active) setArchiveEditions(editions); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [archive, editionYear, club?.id, accessToken, preview, revision]);

  useEffect(() => {
    if (archive && editionYear == null) return;
    let active = true;
    setError(false);
    const input = { target_club_id: club?.id, device_preview: preview };
    const request = sample
      ? (sampleRequest.current ??= import('./wrapped-sample.js').then(({ sampleWrapped, SAMPLE_VIEWER_ID, SAMPLE_CLUB }) => {
        return { ...buildWrappedModel(sampleWrapped(), SAMPLE_VIEWER_ID), clubName: SAMPLE_CLUB.name };
      }))
      : supabaseRpc(archive ? 'load_wrapped_archive' : 'load_wrapped_2026',
        archive ? { ...input, edition_year: editionYear } : input, { accessToken, fresh: true })
        .then((payload) => {
          if (payload?.finalizing) return payload;
          if (!payload || (payload.historical && payload.presentationVersion !== 1)) throw new Error('Wrapped edition unavailable');
          return { ...buildWrappedModel(payload, viewerId), historical: payload.historical === true, clubName: payload.clubName };
        });
    request.then((model) => {
      if (!active) return;
      setFinalizing(model.finalizing === true);
      setResult(model.finalizing ? null : model);
    })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [club?.id, accessToken, viewerId, preview, revision, sample, archive, editionYear]);
  useEffect(() => {
    const node = root.current;
    const siblings = [...(node?.parentElement?.children || [])].filter((element) => element !== node && !element.inert);
    for (const sibling of siblings) sibling.inert = true;
    return () => { for (const sibling of siblings) sibling.inert = false; };
  }, []);
  useLayoutEffect(() => {
    root.current?.scrollTo(0, 0);
    root.current?.querySelector('[data-wrapped-focus]')?.focus({ preventScroll: true });
  }, [view]);
  useLayoutEffect(() => {
    if (detail) {
      scope.current?.querySelector('.close')?.focus({ preventScroll: true });
    } else if (detailTrigger.current) {
      detailTrigger.current.focus({ preventScroll: true });
      detailTrigger.current = null;
    } else if (selection) {
      scope.current?.querySelector('[data-wrapped-focus]')?.focus({ preventScroll: true });
    } else if (shelfTrigger.current) {
      shelfTrigger.current.focus({ preventScroll: true });
      shelfTrigger.current = null;
    }
  }, [detail, selection]);

  useEffect(() => {
    const node = root.current;
    const handleKeys = (event) => {
      if (!node) return;
      const active = document.activeElement;
      if (event.key === 'Escape') {
        if (detail) closeDetails();
        else if (selection) closeTitles();
        else if (clean) setClean(false);
        else if (view === 'configuration' || (archive && view === 'landing')) closeView();
        else onClose();
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (event.key !== 'Tab') return;
      const area = scope.current || node;
      const controls = [...area.querySelectorAll('button:not(:disabled), select, input, a[href]')]
        .filter((entry) => !entry.closest('[inert]') && entry.getClientRects().length);
      const current = controls.indexOf(active);
      if (current < 0 || (current === 0 && event.shiftKey) || (current === controls.length - 1 && !event.shiftKey)) {
        event.preventDefault();
        controls[event.shiftKey ? controls.length - 1 : 0]?.focus();
      }
    };
    window.addEventListener('keydown', handleKeys, true);
    return () => window.removeEventListener('keydown', handleKeys, true);
  });
  const retry = () => {
    sampleRequest.current = null;
    setError(false);
    setRevision((value) => value + 1);
  };
  return <section ref={root} className="wrapped-room" role="dialog" aria-modal="true" aria-label={view === 'archive' ? 'Wrapped Archive' : 'Media Room Wrapped ' + year}
    onTouchStart={handleTouchStart} onTouchEnd={handleTouchEnd} onTouchCancel={handleTouchCancel}>
    <div inert={Boolean(selection || detail)}>
      {view === 'archive' && <>
        <header className="wrapped-masthead">
          <button data-wrapped-focus type="button" onClick={onClose}><ArrowLeft size={17} /> Back</button>
          <span><b>Kit’s Media Room</b><span>{club.name}</span></span>
        </header>
        <div className="wrapped-inner wrapped-archive">
          <h2>Wrapped Archive</h2>
          {error && <div role="alert"><p>The archive could not be loaded.</p><button type="button" onClick={retry}>Try again</button></div>}
          {!archiveEditions && !error && <p role="status">Loading editions…</p>}
          {archiveEditions?.length === 0 && <p>Completed annual editions will appear here.</p>}
          {archiveEditions?.length > 0 && <ul className="wrapped-archive-editions">
            {archiveEditions.map((edition) => <li key={edition.year}>
              <button type="button" onClick={() => selectEdition(edition.year)}>
                <strong>Wrapped {edition.year}</strong><span>{edition.year === 2026 ? 'The Founding Year' : edition.clubName}</span><ArrowRight size={18} />
              </button>
            </li>)}
          </ul>}
        </div>
      </>}
      {view === 'landing' && <>
        <header className="wrapped-masthead">
          <button data-wrapped-focus type="button" onClick={closeView}><ArrowLeft size={17} /> {goBack}</button>
          <span><b>{sample ? 'Sample Wrapped' : 'Kit’s Media Room'}</b><span>{displayClub.name}</span></span>
          {admin && !sample && !archive && !historical && !finalizing && <button type="button" onClick={() => setView('configuration')}><Settings2 size={16} /> Configuration</button>}
        </header>
        <div className="wrapped-cover">
          <ProgrammeHero title={'Wrapped ' + year} label={year === 2026 ? 'The Founding Year' : displayClub.name} year={year} artwork={cover} posterProps={posterProps}
            copy="Your screenings, shelves and shared favourites, collected in one programme.">
            {result && <button className="wrapped-gold" type="button" onClick={start}><Play size={16} /> Start Wrapped</button>}
            {error && <div role="alert"><p>Wrapped could not be loaded.</p><button type="button" onClick={retry}>Try again</button></div>}
            {!error && finalizing && <div role="status"><p>The year-end edition is being preserved.</p><button type="button" onClick={retry}>Check again</button></div>}
            {!result && !error && !finalizing && <p role="status">Loading Wrapped…</p>}
          </ProgrammeHero>
          <footer className="wrapped-edition-note">{sample ? 'Sample edition · All people, media and statistics are fictional.' :
            displayClub.name + (historical || archive ? ' · Archived edition' : finalizing ? ' · Year-end preservation' : ' · Live edition')}</footer>
        </div>
      </>}
      {view === 'configuration' && admin && <WrappedConfiguration clubId={club.id} accessToken={accessToken} onBack={closeView} onChange={() => setConfigurationChanged(true)} />}
      {chapter && !clean && <header className="wrapped-chapter-header">
        <button className="wrapped-exit" type="button" aria-label="Exit Wrapped" onClick={onClose}><X size={19} /></button>
        <nav className="wrapped-chapters" aria-label="Wrapped chapters">
          {chapters.map(({ id, label }) => <button key={id} type="button"
            aria-current={id === view ? 'step' : undefined} data-wrapped-focus={id === view ? '' : undefined}
            onClick={() => openChapter(id)}>{label}</button>)}
        </nav>
        <div className="wrapped-chapter-end">
          {currentScenes && <nav className="wrapped-scene-nav" aria-label="Wrapped scenes">
            <button type="button" aria-disabled={position === 0} aria-label="Previous scene"
              onClick={() => position > 0 && changeScene(position - 1)}><ChevronLeft size={18} /></button>
            <span className="wrapped-progress-count" role="progressbar" aria-label="Scene progress"
              aria-valuenow={position + 1} aria-valuemin={1} aria-valuemax={currentScenes.length}
              aria-valuetext={`Scene ${position + 1} of ${currentScenes.length}`}>
              {position + 1}/{currentScenes.length}
            </span>
            <button type="button" aria-label={lastScene ? chapters.find(({ id }) => id === nextChapter).label : 'Next scene'}
              onClick={() => lastScene ? openChapter(nextChapter) : changeScene(position + 1)}><ChevronRight size={18} /></button>
          </nav>}
          <div className="wrapped-chapter-brand">Wrapped <em>{year}</em>{sample && <small>Sample edition</small>}</div>
        </div>
      </header>}
      {currentScenes && <Presentation key={view} scene={currentScenes[position]} position={position} swipeDirection={swipeTransition?.direction || null}
        onSelect={showTitles} posterProps={posterProps} Shelf={Shelf} viewerRatings={view === 'club' ? viewerRatings : null} />}
      {result && view === 'explorer' && <Explorer model={result} club={displayClub} swipeDirection={swipeTransition?.direction || null}
        onContinue={() => openChapter('yearbook')} showTitles={showTitles} />}
      {result && view === 'yearbook' && <Yearbook model={result} club={displayClub} sample={sample} clean={clean} setClean={setClean}
        swipeDirection={swipeTransition?.direction || null} showTitles={showTitles} onFinish={onClose} />}
    </div>
    {selection && <div className="wrapped-shelf-layer" ref={detail ? null : scope} inert={Boolean(detail)}
      onClick={(event) => { if (event.target === event.currentTarget) closeTitles(); }}>
      <TitleList selection={selection} onClose={closeTitles} posterProps={posterProps} Shelf={Shelf} />
    </div>}
    {detail && <div className="wrapped-details" ref={scope}>{renderDetails(detail, closeDetails)}</div>}
  </section>;
}
