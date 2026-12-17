import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, BookOpen, ChartNoAxesCombined, Film, Play, Settings2, Trophy, UsersRound, X } from 'lucide-react';
import { supabaseRpc } from './supabase.js';
import { buildWrappedModel, wrappedValue } from './wrapped-model.js';
import { directionalTarget } from './tv/navigation.js';
import { Bars, Columns, Coverage, Donut, GenreTiles, Leaderboard, RatingsHistogram, Timeline, Yearbook } from './WrappedGraphics.jsx';
import { Poster, Presentation, ProgrammeHero, VirtualShelf } from './WrappedPresentation.jsx';
import { awardEvidence, clubScenes, distinctTitles, personalScenes, selectArtwork, sharedShelves, viewMetric } from './wrapped-programme.js';
import WrappedConfiguration from './WrappedConfiguration.jsx';
import './wrapped-room.css';

const chapters = [
  { id: 'personal', label: 'Your Year', icon: Film },
  { id: 'club', label: 'The Club’s Year', icon: UsersRound },
  { id: 'explorer', label: 'Behind the Numbers', icon: ChartNoAxesCombined },
  { id: 'yearbook', label: 'The Yearbook', icon: BookOpen },
];

function TitleList({ selection, posterProps, onClose }) {
  const [page, setPage] = useState(0);
  const pageSize = 12;
  const shown = selection.titles.slice(page * pageSize, (page + 1) * pageSize);
  return <section className="wrapped-title-list" role="dialog" aria-modal="true" aria-label={selection.label}>
    <header><div><p className="wrapped-kicker">{wrappedValue(selection.titles.length)} distinct titles</p><h3>{selection.label}</h3></div>
      <button type="button" data-wrapped-focus onClick={onClose} aria-label="Close titles"><X size={20} /></button></header>
    <div className="wrapped-title-grid">{shown.map((item) => <div key={item.id}>
      <Poster item={item} {...posterProps} />
      <small>{[item.year, item.type, item.star_rating ? wrappedValue(item.star_rating, 'stars') : null,
        item.interest ? item.interest + ' Interest' : null].filter(Boolean).join(' · ')}</small>
    </div>)}</div>
    {selection.titles.length > pageSize && <div className="wrapped-title-pagination" aria-label="Title pages">
      <button type="button" aria-disabled={!page} onClick={() => page > 0 && setPage(page - 1)}>Previous titles</button>
      <span aria-live="polite">{page + 1} / {Math.ceil(selection.titles.length / pageSize)}</span>
      <button type="button" aria-disabled={(page + 1) * pageSize >= selection.titles.length}
        onClick={() => (page + 1) * pageSize < selection.titles.length && setPage(page + 1)}>More titles</button>
    </div>}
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
  const prefixes = { cinema: ['history'], critics: ['rating'], watchlist: ['watchlist', 'reaction'], collection: ['catalogue'] };
  return (prefixes[group] || []).some((prefix) => row.id.startsWith(prefix + '.'));
}

function Explorer({ model, club, onContinue, showTitles, initialGroup, posterProps }) {
  const [subjectId, setSubjectId] = useState('club');
  const [group, setGroup] = useState(initialGroup);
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
    ({ collection: ['unique', 'records', 'loves', 'explicit_stamps', 'books', 'games'], cinema: ['viewing', 'viewing.unique', 'runtime'],
      critics: ['pooled_rating', 'member_rating'], watchlist: ['watchlist', 'watchlist.runtime', 'watchlist.virtual', 'watchlist.explicit'] })[group]?.includes(row.id.slice(5)));
  const comparisons = model.people.map((person) => ({ ...viewMetric(person, comparisonId), label: person.name, source: person.id }))
    .sort((a, b) => sort === 'name' ? a.label.localeCompare(b.label) : (b.value ?? -1) - (a.value ?? -1) || a.label.localeCompare(b.label));
  const average = model.averages[comparisonId];
  const histories = (subject ? [subject] : model.people).filter((person) => person.history.length);
  return <div className="wrapped-inner wrapped-explorer">
    <header className="wrapped-explorer-title"><h2>Behind the Numbers</h2>
      <p>Compare the club’s collections, viewing logs and tastes. Select a statistic to see the works behind it.</p></header>
    <div className="wrapped-explorer-topics" role="group" aria-label="Statistic categories">
      {Object.entries({ collection: 'Collections', cinema: 'Viewing', critics: 'Ratings', watchlist: 'Watchlists',
        comparisons: 'Member comparisons', awards: 'Awards' }).map(([id, label]) =>
        <button key={id} type="button" aria-pressed={group === id} onClick={() => setGroup(id)}>{label}</button>)}
    </div>
    <div className="wrapped-controls">
      {group !== 'awards' && group !== 'comparisons' && <label>Edition<select aria-label="Edition" value={subjectId} onChange={(event) => { setSubjectId(event.target.value); }}>
        <option value="club">{club.name}</option>
        {model.personal && <option value="personal">Your Year</option>}
        {model.people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
      </select></label>}
      {group === 'collection' && <label>Chart category<select aria-label="Chart category" value={category} onChange={(event) => setCategory(event.target.value)}>
        <option value="all">All media</option><option value="film">Film</option><option value="television">Television</option>
        <option value="book">Books</option><option value="game">Games</option><option value="other">Other</option>
      </select></label>}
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
    {group === 'critics' && sharedShelves(model).map((collection) => <VirtualShelf key={collection.label}
      collection={collection} limit={6} posterProps={posterProps} onSelect={showTitles} />)}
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
    {group === 'awards' && <div className="wrapped-awards">{model.awards.map((award) => <article key={award.name}>
      {award.titles?.length ? <Poster item={award.titles[0]} {...posterProps} caption={false} /> : <Trophy size={28} />}
      <h3>{award.name}</h3><strong>{award.winners.join(' / ')}</strong><p>{awardEvidence(award)}</p>
      {award.titles?.length > 1 && <button type="button" onClick={(event) => showTitles(award.name, award.titles, event.currentTarget)}>All winning titles</button>}
    </article>)}</div>}
    <div className="wrapped-explorer-end"><button className="wrapped-gold" type="button" onClick={onContinue}>The Yearbook <ArrowRight size={17} /></button></div>
  </div>;
}

export default function WrappedRoom({ club, viewerId, accessToken, preview, admin, tv, onClose, sample, PosterImage, renderDetails }) {
  const root = useRef(null);
  const sampleRequest = useRef(null);
  const scope = useRef(null);
  const shelfTrigger = useRef(null);
  const detailTrigger = useRef(null);
  const [view, setView] = useState('landing');
  const [positions, setPositions] = useState({ personal: 0, club: 0 });
  const [selection, setSelection] = useState(null);
  const [detail, setDetail] = useState(null);
  const [clean, setClean] = useState(false);
  const [explorerGroup, setExplorerGroup] = useState('collection');
  const [result, setResult] = useState(null);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [configurationChanged, setConfigurationChanged] = useState(false);
  const goBack = sample ? 'Features' : 'Home';
  const displayClub = sample ? { name: result?.clubName || 'The Fictional Film Society' } : club;
  const chapter = chapters.find((entry) => entry.id === view);
  const scenes = useMemo(() => result && ({
    personal: personalScenes(result.personal, result.year), club: clubScenes(result, displayClub.name),
  }), [result, displayClub.name]);
  const cover = useMemo(() => selectArtwork(result?.works ?? [], 6), [result]);
  const openChapter = (id, group = 'collection') => {
    setExplorerGroup(group);
    setView(id);
  };
  const closeView = () => {
    if (view === 'landing') { onClose(); return; }
    if (configurationChanged) {
      setConfigurationChanged(false);
      setResult(null);
      setRevision((value) => value + 1);
    }
    setView('landing');
  };
  const start = () => { setPositions({ personal: 0, club: 0 }); setView('personal'); };
  const showTitles = (label, titles, trigger, group) => {
    if (group) { openChapter('explorer', group); return; }
    const works = distinctTitles(titles);
    if (!works.length) return;
    shelfTrigger.current = trigger || document.activeElement;
    setSelection({ label, titles: works });
  };
  const closeTitles = () => setSelection(null);
  const closeDetails = () => setDetail(null);
  const openDetails = (item, trigger) => {
    detailTrigger.current = trigger;
    setDetail(item);
  };
  const posterProps = { PosterImage, onOpen: openDetails };

  useEffect(() => {
    let active = true;
    setError(false);
    const request = sample
      ? (sampleRequest.current ??= import('./wrapped-sample.js').then(({ sampleWrapped, SAMPLE_VIEWER_ID, SAMPLE_CLUB }) => {
        return { ...buildWrappedModel(sampleWrapped(), SAMPLE_VIEWER_ID), clubName: SAMPLE_CLUB.name };
      }))
      : supabaseRpc('load_wrapped_2026', { target_club_id: club.id, device_preview: preview }, { accessToken, fresh: true })
        .then((payload) => buildWrappedModel(payload, viewerId));
    request.then((model) => { if (active) setResult(model); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [club?.id, accessToken, viewerId, preview, revision, sample]);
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
      const back = ['Escape', 'BrowserBack', 'GoBack'].includes(event.key)
        || (tv && event.key === 'Backspace' && !active?.matches('input, textarea')) || [461, 10009].includes(event.keyCode);
      if (back) {
        if (detail) closeDetails();
        else if (selection) closeTitles();
        else if (clean) setClean(false);
        else closeView();
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      const arrow = tv && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key);
      if (event.key !== 'Tab' && !arrow) return;
      if (arrow && ['SELECT', 'INPUT'].includes(active?.tagName)) return;
      const area = scope.current || node;
      const controls = [...area.querySelectorAll('button:not(:disabled), select, input, a[href]')]
        .filter((entry) => !entry.closest('[inert]') && entry.getClientRects().length);
      const current = controls.indexOf(active);
      if (arrow) {
        const point = (element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return { element, x: x + width / 2, y: y + height / 2, width, height };
        };
        const next = current < 0 ? controls[0] : directionalTarget(point(active),
          controls.filter((element) => element !== active).map(point), event.key.slice(5));
        event.preventDefault();
        event.stopImmediatePropagation();
        next?.focus();
        if (!next) (area.querySelector('.media-drawer, .wrapped-title-list') || node).scrollBy({
          top: event.key === 'ArrowDown' ? 140 : event.key === 'ArrowUp' ? -140 : 0,
        });
      } else if (current < 0 || (current === 0 && event.shiftKey) || (current === controls.length - 1 && !event.shiftKey)) {
        event.preventDefault();
        controls[event.shiftKey ? controls.length - 1 : 0]?.focus();
      }
    };
    window.addEventListener('keydown', handleKeys, true);
    return () => window.removeEventListener('keydown', handleKeys, true);
  });
  return <section ref={root} className={'wrapped-room' + (tv ? ' is-tv' : '')} role="dialog" aria-modal="true" aria-label="Media Room Wrapped 2026">
    <div inert={Boolean(selection || detail)}>
      {view === 'landing' && <>
        <header className="wrapped-masthead">
          <button data-wrapped-focus type="button" onClick={onClose}><ArrowLeft size={17} /> {goBack}</button>
          <span><b>{sample ? 'Sample Wrapped' : 'Kit’s Media Room'}</b><span>{displayClub.name}</span></span>
          {admin && !sample && <button type="button" onClick={() => setView('configuration')}><Settings2 size={16} /> Configuration</button>}
        </header>
        <div className="wrapped-cover">
          <ProgrammeHero title="Wrapped 2026" label="The Founding Year" year={2026} artwork={cover} posterProps={posterProps}
            copy="Your screenings, shelves and shared favourites, collected in one programme.">
            {result && <button className="wrapped-gold" type="button" onClick={start}><Play size={16} /> Start Wrapped</button>}
            {error && <div role="alert"><p>Wrapped could not be loaded.</p><button type="button" onClick={() => { sampleRequest.current = null; setRevision((value) => value + 1); }}>Try again</button></div>}
            {!result && !error && <p role="status">Loading Wrapped…</p>}
          </ProgrammeHero>
          <footer className="wrapped-edition-note">{sample ? 'Sample edition · All people, media and statistics are fictional.' : displayClub.name + ' · Live edition'}</footer>
        </div>
      </>}
      {view === 'configuration' && admin && <WrappedConfiguration clubId={club.id} accessToken={accessToken} onBack={closeView} onChange={() => setConfigurationChanged(true)} />}
      {chapter && !clean && <header className="wrapped-chapter-header">
        <div className="wrapped-chapter-mast">
          <button type="button" onClick={closeView}><ArrowLeft size={16} /> Cover</button>
          <span className="wrapped-chapter-brand">Wrapped <em>2026</em></span>
          <span className="wrapped-chapter-edition">{sample ? 'Sample edition' : displayClub.name}</span>
        </div>
        <nav className="wrapped-chapters" aria-label="Wrapped chapters">
          {chapters.map(({ id, label, icon: Icon }) => <button key={id} type="button"
            aria-current={id === view ? 'step' : undefined} data-wrapped-focus={id === view ? '' : undefined}
            onClick={() => openChapter(id)}><Icon size={18} aria-hidden="true" /><span>{label}</span></button>)}
        </nav>
      </header>}
      {scenes?.[view] && <Presentation key={view} scenes={scenes[view]} position={positions[view]} tv={tv}
        setPosition={(index) => setPositions((all) => ({ ...all, [view]: index }))}
        onContinue={() => openChapter(view === 'personal' ? 'club' : 'explorer')}
        nextChapter={view === 'personal' ? 'The Club’s Year' : 'Behind the Numbers'}
        onSelect={showTitles} posterProps={posterProps} paused={Boolean(detail || selection)} />}
      {result && view === 'explorer' && <Explorer key={explorerGroup} initialGroup={explorerGroup} model={result} club={displayClub}
        onContinue={() => openChapter('yearbook')} showTitles={showTitles} posterProps={posterProps} />}
      {result && view === 'yearbook' && <Yearbook model={result} club={displayClub} sample={sample} clean={clean} setClean={setClean}
        showTitles={showTitles} onFinish={closeView} />}
    </div>
    {selection && <div className="wrapped-shelf-layer" ref={detail ? null : scope} inert={Boolean(detail)}
      onClick={(event) => { if (event.target === event.currentTarget) closeTitles(); }}>
      <TitleList selection={selection} onClose={closeTitles} posterProps={posterProps} />
    </div>}
    {detail && <div className="wrapped-details" ref={scope}>{renderDetails(detail, closeDetails)}</div>}
  </section>;
}
