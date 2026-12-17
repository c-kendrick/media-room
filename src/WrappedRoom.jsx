import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, BarChart3, BookOpen, Clapperboard, Film, Play, Pause, Settings2, Trophy, X } from 'lucide-react';
import { supabaseRpc } from './supabase.js';
import { buildWrappedModel, wrappedValue } from './wrapped-model.js';
import { directionalTarget } from './tv/navigation.js';
import { Artwork, Bars, Coverage, Donut, Timeline, Yearbook } from './WrappedGraphics.jsx';
import WrappedConfiguration from './WrappedConfiguration.jsx';
import './wrapped-room.css';

const awardEvidence = (award) => award.evidence || (award.name === 'The Marathon' ? wrappedValue(award.value, 'minutes') + ' of known runtime' : wrappedValue(award.value) + ' recorded');
const viewMetric = (subject, id) => subject?.metrics.find((entry) => entry.id === id);
const withData = (metrics) => metrics.filter((entry) => entry && entry.value !== null);

function chaptersFor(model, personal, clubName) {
  const person = model.personal;
  const summary = (subject, ids) => withData(ids.map((id) => viewMetric(subject, id)));
  const available = (subject, id) => viewMetric(subject, id)?.value != null;
  if (personal && person) {
    const { name, personality, works, viewingRatingSpread, history, genres, platforms, months, films, ratingSpread, watchlist } = person;
    return [
      { title: name + ', the house lights are down.', label: 'The founding year', copy: 'One year of collecting, discovering and sharing in Kit Media Room.', arts: works, palette: 'wine' },
      { title: 'The Collector', label: 'On the shelves', copy: 'A catalogue of worlds worth keeping close.', metrics: summary(person, ['catalogue.unique', 'catalogue.owned', 'catalogue.libraries']), bars: person.types, arts: works, palette: 'amber' },
      person.hasViewing && { title: 'A Year at the Movies', label: 'The 2026 programme', copy: 'Your viewing shelves tell this part of the story.', metrics: summary(person, ['history.films', 'history.television', 'history.runtime']), bars: person.filmGenres, arts: films, palette: 'wine' },
      history.length > 1 && { title: 'Before the opening credits', label: 'The back catalogue', copy: 'Earlier viewing, preserved in your annual shelves.', metrics: summary(person, ['history.retro']), bars: history, arts: history.flatMap((row) => row.titles), palette: 'blue', timeline: true },
      months.length > 0 && { title: 'The days that made the cut', label: 'Dated screenings', copy: 'Each bar uses individual dates recorded for films on your 2026 viewing shelves.', metrics: summary(person, ['history.dated']), bars: months, arts: person.datedFilms, palette: 'teal' },
      viewingRatingSpread.length > 0 && { title: 'Notes from the screening room', label: '2026 viewing ratings', metrics: summary(person, ['rating.viewing', 'history.fresh_films']), bars: viewingRatingSpread, arts: films, palette: 'wine' },
      ratingSpread.length > 0 && { title: 'Everyone’s a Critic', label: 'Personal ratings', copy: 'Your stars, counted once per work across your catalogue.', metrics: summary(person, ['rating.count', 'rating.mean', 'rating.five_stars']), bars: ratingSpread, arts: person.rated, palette: 'blue' },
      { title: personality[0], label: 'Your taste profile', copy: personality[1] + '.', bars: genres, arts: works, palette: 'teal' },
      watchlist.length > 0 && { title: 'The Watchlist That Got Away', label: 'Unfinished business', copy: 'There’s always next year. The watchlist will be here when you get back.', metrics: summary(person, ['watchlist.unique', 'watchlist.priority', 'watchlist.runtime']), arts: watchlist, palette: 'wine' },
      available(person, 'catalogue.books') && person.books.length > 0 && { title: 'Off the page', label: 'Books', metrics: summary(person, ['catalogue.books', 'history.books', 'catalogue.queue']), bars: person.authors, arts: person.books, palette: 'amber' },
      available(person, 'catalogue.games') && person.games.length > 0 && { title: 'Continue?', label: 'Video games', metrics: summary(person, ['catalogue.games', 'history.games']), bars: platforms, arts: person.games, palette: 'blue' },
      { title: 'See you in the next reel, ' + name + '.', label: 'Closing credits', copy: 'The founding year is still being written. Come back after your next discovery.', arts: works, closing: true, palette: 'wine' },
    ].filter(Boolean);
  }
  return [
    { title: clubName + ' presents', label: 'Premiere night', copy: 'The Founding Year · Kit Media Room Wrapped 2026', arts: model.works, palette: 'wine' },
    { title: 'The collection takes the stage', label: 'The Club’s Year', metrics: summary(model, ['club.unique', 'club.records', 'club.loves']), bars: model.types, arts: model.works, palette: 'amber' },
    available(model, 'club.viewing') && { title: 'A year on the big screen', label: 'The screening room', metrics: summary(model, ['club.viewing', 'club.viewing.unique', 'club.runtime']), bars: model.people.filter((person) => person.hasViewing).map((person) => ({ label: person.name, value: person.films.length })), arts: model.people.flatMap((person) => person.films), palette: 'teal' },
    available(model, 'club.watchlist') && { title: 'Unfinished Business', label: clubName + ' Main Watchlist', copy: 'The titles the club keeps coming back to, and the plans still on the board.', metrics: summary(model, ['club.watchlist', 'club.watchlist.virtual', 'club.watchlist.explicit']), bars: model.topmost.slice(0, 4).map((item) => ({ label: item.title, value: item.interest })), arts: model.topmost, palette: 'wine' },
    available(model, 'club.pooled_rating') && { title: 'The critics have spoken', label: 'Personal stars', metrics: summary(model, ['club.member_rating', 'club.pooled_rating']), bars: model.people.filter((person) => available(person, 'rating.mean')).map((person) =>
      ({ label: person.name, value: viewMetric(person, 'rating.mean').value, display: wrappedValue(viewMetric(person, 'rating.mean').value, 'stars') })), arts: model.shared.map((entry) => entry.item), palette: 'blue' },
    model.genres.length > 0 && { title: 'A house with many tastes', label: 'The club’s genres', bars: model.genres, arts: model.works, palette: 'teal' },
    ...model.awards.map((award, index) => ({
      title: award.name, label: 'Founding year awards', copy: awardEvidence(award), winner: award.winners.join(' / '),
      arts: award.poster ? [{ poster_url: award.poster, title: award.winners[0] }] : [], palette: index % 2 ? 'amber' : 'wine',
    })),
    ...model.people.map((member) => ({
      title: member.name, label: 'The member spotlight', copy: member.personality[1] + '.', winner: member.personality[0],
      arts: member.works, metrics: summary(member, ['catalogue.unique', 'history.films', 'history.games']), palette: 'teal',
    })),
    { title: 'A founding year in good company.', label: 'End credits', copy: model.people.map((person) => person.name).join(' · '), arts: model.works, closing: true, palette: 'wine' },
  ].filter(Boolean);
}

function Presentation({ chapters, startPlaying, onBack, sample }) {
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(startPlaying);
  const slide = chapters[position];
  const last = position === chapters.length - 1;
  useEffect(() => {
    if (!playing || last) return;
    const timer = setTimeout(() => setPosition((value) => value + 1), 9200);
    return () => clearTimeout(timer);
  }, [playing, last, position]);
  const change = (offset) => setPosition((value) => Math.min(chapters.length - 1, Math.max(0, value + offset)));
  return <div className="wrapped-presentation">
    <header className="wrapped-show-header">
      <button data-wrapped-focus type="button" onClick={onBack}><ArrowLeft size={17} /> Wrapped</button>
      <div className="wrapped-reel-progress" role="progressbar" aria-label="Presentation progress" aria-valuenow={position + 1} aria-valuemin={1} aria-valuemax={chapters.length}>
        <i style={{ width: ((position + 1) / chapters.length) * 100 + '%' }} />
      </div>
      <span>{sample && 'Sample · '}{position + 1} / {chapters.length}</span>
    </header>
    <article key={position} className={'wrapped-slide wrapped-palette-' + slide.palette} aria-live={playing ? 'off' : 'polite'}>
      <div className="wrapped-slide-content">
        <p className="wrapped-kicker">{slide.label}</p>
        {slide.winner && <Trophy className="wrapped-trophy" aria-hidden="true" />}
        <h2>{slide.title}</h2>
        {slide.winner && <div className="wrapped-winner">{slide.winner}</div>}
        {slide.copy && <p className="wrapped-slide-copy">{slide.copy}</p>}
        {slide.metrics?.length > 0 && <div className="wrapped-slide-metrics">{slide.metrics.map((row) =>
          <div key={row.id}><strong>{wrappedValue(row.value, row.unit)}</strong><span>{row.label}</span><Coverage coverage={row.coverage} /></div>)}</div>}
        {slide.bars?.length > 0 && <Bars rows={slide.bars} limit={5} chronological={slide.timeline} />}
      </div>
      <Artwork titles={slide.arts} limit={6} decorative />
      {slide.closing && <span className="wrapped-end" aria-hidden="true">Fin.</span>}
    </article>
    <footer className="wrapped-show-controls">
      <button type="button" disabled={!position} onClick={() => change(-1)}><ArrowLeft size={18} /> Previous</button>
      <label className="wrapped-chapter-select"><span>Chapter</span><select aria-label="Go to chapter" value={position} onChange={(event) => setPosition(Number(event.target.value))}>
        {chapters.map((chapter, index) => <option value={index} key={index}>{chapter.title}</option>)}
      </select></label>
      <button type="button" aria-pressed={playing && !last} disabled={last} onClick={() => setPlaying((value) => !value)}>
        {playing && !last ? <Pause size={16} /> : <Play size={16} />}{playing && !last ? 'Pause' : 'Auto play'}
      </button>
      {last ? <button className="wrapped-gold" type="button" onClick={() => { setPosition(0); setPlaying(startPlaying); }}>Replay</button>
        : <button className="wrapped-gold" type="button" onClick={() => change(1)}>Next <ArrowRight size={18} /></button>}
    </footer>
  </div>;
}

function TitleList({ selection, onClose }) {
  const [limit, setLimit] = useState(30);
  return <section className="wrapped-title-list" aria-label={selection.label} tabIndex={-1} ref={(node) => { if (node && !node.contains(document.activeElement)) node.focus({ preventScroll: true }); }}>
    <header><h3>{selection.label} <small>{selection.titles.length}</small></h3>
      <button type="button" onClick={onClose} aria-label="Close titles"><X size={18} /></button></header>
    <div className="wrapped-title-grid">{selection.titles.slice(0, limit).map((item, index) => <article key={item.id + '/' + index}>
      {item.poster_url && <img src={item.poster_url} alt="" loading="lazy" decoding="async" onError={(event) => { event.currentTarget.hidden = true; }} />}
      <div><b>{item.title}</b><small>{[item.year, item.type, item.star_rating ? wrappedValue(item.star_rating, 'stars') : null,
        item.interest ? item.interest + ' Interest' : null].filter(Boolean).join(' · ')}</small>
        {item.explicit && <small>{item.explicit.length} Priority · {item.virtual.length} Virtual</small>}</div>
    </article>)}</div>
    {limit < selection.titles.length && <button type="button" onClick={() => setLimit((value) => value + 30)}>Show more titles</button>}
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
            onClick={() => onSelect(date, titles)} /> : <i key={date} aria-hidden="true" />;
        })}
      </div>;
    })}
  </div>;
}

function metricScope(row, group) {
  const prefixes = { cinema: ['history'], critics: ['rating'], watchlist: ['watchlist', 'reaction'], collection: ['catalogue'] };
  return (prefixes[group] || []).some((prefix) => row.id.startsWith(prefix + '.'));
}

function Explorer({ model, club, onBack }) {
  const [subjectId, setSubjectId] = useState('club');
  const [group, setGroup] = useState('collection');
  const [selection, setSelection] = useState(null);
  const [sort, setSort] = useState('value');
  const [category, setCategory] = useState('all');
  const [comparisonId, setComparisonId] = useState('catalogue.unique');
  const subject = subjectId === 'personal' ? model.personal : model.people.find((person) => person.id === subjectId);
  const showTitles = (label, titles) => setSelection({ label, titles });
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
  return <div className="wrapped-inner wrapped-explorer">
    <button data-wrapped-focus type="button" onClick={onBack}>← Wrapped</button>
    <header className="wrapped-explorer-title"><p className="wrapped-kicker">The founding year</p><h2>Behind the Numbers</h2>
      <p>Compare the club’s collections, viewing logs and tastes. Select a statistic to see the works behind it.</p></header>
    <div className="wrapped-controls">
      <label>Edition<select aria-label="Edition" value={subjectId} onChange={(event) => { setSubjectId(event.target.value); setSelection(null); }}>
        <option value="club">{club.name}</option>
        {model.personal && <option value="personal">Your Year</option>}
        {model.people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
      </select></label>
      <label>Chapter<select aria-label="Chapter" value={group} onChange={(event) => { setGroup(event.target.value); setSelection(null); }}>
        <option value="collection">The Collector</option><option value="cinema">At the Movies</option><option value="critics">The Critics</option>
        <option value="watchlist">Unfinished Business</option><option value="comparisons">Member comparisons</option><option value="awards">The Awards</option>
      </select></label>
      {group === 'collection' && <label>Chart category<select aria-label="Chart category" value={category} onChange={(event) => setCategory(event.target.value)}>
        <option value="all">All media</option><option value="film">Film</option><option value="television">Television</option>
        <option value="book">Books</option><option value="game">Games</option><option value="other">Other</option>
      </select></label>}
    </div>
    {metrics?.length > 0 && <div className="wrapped-metric-list">{metrics.map((row) => {
      const details = <><span>{row.label}</span><strong>{wrappedValue(row.value, row.unit)}</strong><Coverage coverage={row.coverage} /></>;
      return row.titles.length ? <button key={row.id} type="button" onClick={() => showTitles(row.label, row.titles)}>{details}</button> : <div key={row.id}>{details}</div>;
    })}</div>}
    {selection && <TitleList key={selection.label} selection={selection} onClose={() => setSelection(null)} />}
    {group === 'collection' && <div className="wrapped-chart-grid">
      <section><h3>Media mix</h3><Donut rows={(subject || model).types.filter(visible)} onSelect={showTitles} /></section>
      <section><h3>Release decades</h3><Bars rows={selectedCategory((subject || model).decades)} onSelect={showTitles} chronological /></section>
      <section><h3>Genres</h3><Bars rows={selectedCategory((subject || model).genres)} onSelect={showTitles} /></section>
      {subject && <><section><h3>Largest shelves</h3><Bars rows={selectedCategory(subject.shelfSizes)} onSelect={showTitles} /></section>
        <section><h3>Largest libraries</h3><Bars rows={selectedCategory(subject.librarySizes)} onSelect={showTitles} /></section>
        <section><h3>Platforms</h3><Bars rows={selectedCategory(subject.platforms)} onSelect={showTitles} /></section>
        <section><h3>Formats</h3><Bars rows={selectedCategory(subject.formats)} onSelect={showTitles} /></section></>}
    </div>}
    {group === 'cinema' && <div className="wrapped-chart-grid">
      <section><h3>Recorded film viewings by year</h3>{(subject ? [subject] : model.people).filter((person) => person.history.length).map((person) =>
        <div key={person.id}><h4>{person.name}</h4><Timeline rows={person.history} onSelect={showTitles} /></div>)}</section>
      <section><h3>Directors</h3><Bars rows={(subject || model).directors} onSelect={showTitles} /></section>
      {subject && <section><h3>Months with individual dates</h3><p>Available dates on films in the 2026 viewing logs.</p><Bars rows={subject.months} onSelect={showTitles} chronological />
        <ViewingCalendar rows={subject.datedFilms} onSelect={showTitles} /></section>}
      {subject?.extremes.length > 0 && <section><h3>Viewing records</h3><div className="wrapped-extremes">
        {subject.extremes.map(({ label, item, value, unit }) => <button key={label} type="button" onClick={() => showTitles(label, [item])}>
          <small>{label}</small><b>{item.title}</b><span>{wrappedValue(value, unit)}</span>
        </button>)}</div></section>}
    </div>}
    {group === 'critics' && <div className="wrapped-chart-grid">
      {subject && <section><h3>Rating distribution</h3><Bars rows={subject.ratingSpread} onSelect={showTitles} chronological /></section>}
      {subject && <section><h3>2026 viewing ratings</h3><Bars rows={subject.viewingRatingSpread} onSelect={showTitles} chronological /></section>}
      <section><h3>Shared ratings</h3><p>At least two members rated each work.</p><Bars rows={model.shared.map(({ item, average, sample }) =>
        ({ label: item.title, value: average, display: wrappedValue(average, 'stars') + ' · ' + sample, titles: [item] }))} onSelect={showTitles} /></section>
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
      <p>Club average {wrappedValue(average?.value, comparisons[0]?.unit)} · {average?.sample || 0} eligible members</p>
      <Bars rows={comparisons.map((row) => ({
        ...row, display: wrappedValue(row.value, row.unit) + (row.value != null && average?.value ? ' · ' +
          new Intl.NumberFormat('en-AU', { style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 0 }).format(row.value / average.value - 1) : ''),
      }))} onSelect={showTitles} />
      <h3>How the club overlaps</h3><p>Rating agreement uses an average star gap across at least three shared ratings. Genre overlap compares the sets of recorded genres.</p>
      <div className="wrapped-table-scroll"><table>
        <thead><tr><th scope="col">Pair</th><th scope="col">Catalogue</th><th scope="col">Watchlist</th><th scope="col">Rated titles</th><th scope="col">Rating agreement</th><th scope="col">Genre overlap</th></tr></thead>
        <tbody>{model.comparisons.map((row) => <tr key={row.first + '/' + row.second}>
          <th scope="row">{row.first} / {row.second}</th>
          {[[row.catalogue, 'Shared catalogue'], [row.watchlist, 'Shared watchlist'], [row.ratedInCommon, 'Common ratings']].map(([titles, name]) =>
            <td key={name}>{titles.length ? <button type="button" onClick={() => showTitles(name, titles)}>{titles.length}</button> : '0'}</td>)}
          <td>{row.score == null ? 'Insufficient sample' : Math.round(row.score) + '%'}</td>
          <td>{row.genreSimilarity == null ? 'Insufficient sample' : Math.round(row.genreSimilarity) + '%'}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
    {group === 'awards' && <div className="wrapped-awards">{model.awards.map((award) => <article key={award.name}>
      <Trophy size={28} /><h3>{award.name}</h3><strong>{award.winners.join(' / ')}</strong><p>{awardEvidence(award)}</p>
    </article>)}</div>}
  </div>;
}

export default function WrappedRoom({ club, viewerId, accessToken, preview, admin, tv, onClose, sample }) {
  const root = useRef(null);
  const sampleRequest = useRef(null);
  const [view, setView] = useState('landing');
  const [result, setResult] = useState(null);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [configurationChanged, setConfigurationChanged] = useState(false);
  const goBack = sample ? 'Features' : 'Home';
  const displayClub = sample ? { name: result?.clubName || 'The Fictional Film Society' } : club;
  const closeView = () => {
    if (view === 'landing') { onClose(); return; }
    if (configurationChanged) {
      setConfigurationChanged(false);
      setResult(null);
      setRevision((value) => value + 1);
    }
    setView('landing');
  };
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
  useEffect(() => {
    root.current?.scrollTo(0, 0);
    root.current?.querySelector('[data-wrapped-focus]')?.focus({ preventScroll: true });
  }, [view]);
  useEffect(() => {
    const node = root.current;
    const handleKeys = (event) => {
      if (!node) return;
      if ((['Escape', 'BrowserBack', 'GoBack'].includes(event.key) || (tv && event.key === 'Backspace' && !document.activeElement?.matches('input, textarea'))) || event.keyCode === 461 || event.keyCode === 10009) {
        if (node.querySelector('.wrapped-yearbook.is-clean')) {
          node.querySelector('.wrapped-clean-exit')?.click();
        } else {
          closeView();
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      const arrow = tv && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key);
      if (event.key !== 'Tab' && !arrow) return;
      const active = document.activeElement;
      if (arrow && ['SELECT', 'INPUT'].includes(active?.tagName)) return;
      const controls = [...node.querySelectorAll('button:not(:disabled), select, input, a[href]')].filter((entry) => entry.getClientRects().length);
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
        if (!next) node.scrollBy({ top: event.key === 'ArrowDown' ? 140 : event.key === 'ArrowUp' ? -140 : 0 });
      } else if (current < 0 || (current === 0 && event.shiftKey) || (current === controls.length - 1 && !event.shiftKey)) {
        event.preventDefault();
        controls[event.shiftKey ? controls.length - 1 : 0]?.focus();
      }

    };
    window.addEventListener('keydown', handleKeys, true);
    return () => window.removeEventListener('keydown', handleKeys, true);
  });
  return <section ref={root} className={'wrapped-room' + (tv ? ' is-tv' : '')} role="dialog" aria-modal="true" aria-label="Media Room Wrapped 2026">
    {view === 'landing' && <>
      <header className="wrapped-masthead"><button data-wrapped-focus type="button" onClick={onClose}><ArrowLeft size={17} /> {goBack}</button>
        <span>{sample ? 'Sample Wrapped' : 'Kit Media Room'} <i /> {displayClub.name}</span>
        {admin && !sample && <button type="button" onClick={() => setView('configuration')}><Settings2 size={17} /> <span>Configuration</span></button>}
      </header>
      <div className="wrapped-marquee">
        <Artwork titles={result?.works || []} decorative />
        <div className="wrapped-marquee-content"><p className="wrapped-kicker">The Founding Year</p><h1>Wrapped<span>2026</span></h1>
          <p>The collections, discoveries and debates that made our first year.</p></div>
      </div>
      <div className="wrapped-programme">
        {error && <div role="alert"><p>Wrapped could not be loaded for this club.</p><button type="button" onClick={() => { sampleRequest.current = null; setRevision((value) => value + 1); }}>Try again</button></div>}
        {!result && !error && <p role="status">Preparing the programme…</p>}
        {result && <>
          <div className="wrapped-programme-grid">
            {result.personal && <button type="button" onClick={() => setView('personal')}><Film /><strong>Your Year</strong><span>{result.personal.name}’s founding-year retrospective</span></button>}
            <button type="button" onClick={() => setView('club')}><Clapperboard /><strong>The Club’s Year</strong><span>Shared tastes, big-screen highlights and awards</span></button>
            <button type="button" onClick={() => setView('explorer')}><BarChart3 /><strong>Behind the Numbers</strong><span>Explore the works and compare members</span></button>
            <button type="button" onClick={() => setView('yearbook')}><BookOpen /><strong>The Yearbook</strong><span>Collect the highlights as shareable pages</span></button>
          </div>
          <div className="wrapped-programme-foot"><button type="button" className="wrapped-gold" onClick={() => setView('premiere')}><Play size={18} /> Premiere Night</button>
            <p>{sample ? 'Fictional edition · All people, titles and statistics are generated for this run.' : 'Live edition · The founding year is still being written.'}</p></div>
        </>}
      </div>
    </>}
    {view === 'configuration' && admin && <WrappedConfiguration clubId={club.id} accessToken={accessToken} onBack={closeView} onChange={() => setConfigurationChanged(true)} />}
    {result && ['personal', 'club', 'premiere'].includes(view) && <Presentation key={view} chapters={chaptersFor(result, view === 'personal', displayClub.name)} onBack={closeView} startPlaying={view === 'premiere'} sample={sample} />}
    {result && view === 'explorer' && <Explorer model={result} club={displayClub} onBack={closeView} />}
    {result && view === 'yearbook' && <Yearbook model={result} club={displayClub} sample={sample} onBack={closeView} />}
  </section>;
}
