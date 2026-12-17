import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, ImageDown, Trophy } from 'lucide-react';
import { wrappedValue } from './wrapped-model.js';
import { awardEvidence, awardGroups, memberContributions, selectArtwork, viewMetric } from './wrapped-programme.js';

export function Coverage({ coverage }) {
  if (!coverage) return null;
  const { observed, eligible, label = 'with data' } = coverage;
  return <small>{eligible == null ? observed : observed + ' of ' + eligible} {label}</small>;
}

export function Bars({ rows, onSelect, limit = 10, chronological = false }) {
  if (!rows?.length) return <p className="wrapped-muted">There is no recorded data for this view.</p>;
  const visible = rows.slice(0, limit);
  const max = Math.max(1, ...visible.map((row) => row.value ?? 0));
  return <div className={'wrapped-bars' + (chronological ? ' is-chronological' : '')}>
    {visible.map((row) => {
      const body = <><span>{row.label ?? row.year}</span><i aria-hidden="true" style={{ '--share': (row.value ?? 0) / max }} /><b>{row.display ?? wrappedValue(row.value)}</b></>;
      return onSelect && row.titles?.length
        ? <button type="button" className="wrapped-bar" key={row.label ?? row.year} onClick={(event) => onSelect(row.label ?? String(row.year), row.titles, event.currentTarget)}>{body}</button>
        : <div className="wrapped-bar" key={row.label ?? row.year}>{body}</div>;
    })}
  </div>;
}

const colours = ['#794935', '#688064', '#94575e', '#bf8d55', '#766254'];

export function Donut({ rows, onSelect }) {
  const total = rows.reduce((sum, entry) => sum + entry.value, 0);
  if (!total) return null;
  let cumulative = 0;
  const stops = rows.map((row, index) => {
    const start = cumulative;
    cumulative += 100 * row.value / total;
    return colours[index % colours.length] + ' ' + start + '% ' + cumulative + '%';
  });
  return <div className="wrapped-donut">
    <div className="wrapped-donut-chart" aria-hidden="true" style={{ background: 'conic-gradient(' + stops.join(', ') + ')' }}><b>{wrappedValue(total)}</b></div>
    <div className="wrapped-donut-labels">{rows.map((row, index) =>
      <button key={row.key} type="button" onClick={(event) => onSelect(row.label, row.titles, event.currentTarget)}><i style={{ background: colours[index % colours.length] }} />{row.label}<b>{row.value}</b></button>)}</div>
  </div>;
}

export function Timeline({ rows, onSelect }) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  if (!rows.length) return null;
  return <div className="wrapped-timeline" aria-label="Recorded film viewings by year">
    {rows.map((row) => <button key={row.year} type="button" disabled={!row.titles.length}
      onClick={(event) => onSelect(String(row.year), row.titles, event.currentTarget)}><b>{row.value}</b><i aria-hidden="true" style={{ '--height': row.value / max }} /><span>{row.year}</span></button>)}
  </div>;
}

export function Columns({ rows, onSelect, limit = 16 }) {
  if (!rows.length) return <p className="wrapped-muted">There is no recorded data for this view.</p>;
  const visible = rows.slice(-limit);
  const max = Math.max(1, ...visible.map((row) => row.value));
  return <div className="wrapped-columns-scroll">
    <div className="wrapped-columns" style={{ '--columns': visible.length }}>{visible.map((row) => {
      const GraphColumn = row.titles.length ? 'button' : 'div';
      return <GraphColumn key={row.key} className="wrapped-column"
        {...(row.titles.length ? { type: 'button', onClick: (event) => onSelect(row.label, row.titles, event.currentTarget) } : {})}
        aria-label={row.label + ', ' + row.value + (row.value === 1 ? ' title' : ' titles')}>
        <strong>{wrappedValue(row.value)}</strong><i style={{ '--height': row.value / max }} aria-hidden="true" />
        <span>{row.label}</span>
      </GraphColumn>;
    })}</div>
  </div>;
}

export function RatingsHistogram({ rows, onSelect }) {
  if (!rows.length) return <p className="wrapped-muted">There are no ratings for this view.</p>;
  const bins = Array.from({ length: 10 }, (_, index) => {
    const key = (index + 1) / 2;
    return rows.find((row) => row.key === key) || { key, label: key + ' ★', value: 0, titles: [] };
  });
  return <Columns rows={bins} onSelect={onSelect} />;
}

export function GenreTiles({ rows, onSelect }) {
  if (!rows.length) return <p className="wrapped-muted">There are no recorded genres for this view.</p>;
  return <div className="wrapped-genre-tiles">{rows.slice(0, 10).map((row, index) => <button key={row.key}
    data-primary={index < 2} type="button" onClick={(event) => onSelect(row.label, row.titles, event.currentTarget)}>
    <strong>{wrappedValue(row.value)}</strong><span>{row.label}</span><ArrowRight size={15} aria-hidden="true" />
  </button>)}</div>;
}

export function Leaderboard({ rows, average, onSelect }) {
  const unit = rows[0]?.unit;
  const max = Math.max(1, average?.value ?? 0, ...rows.map((row) => row.value ?? 0));
  return <section className="wrapped-leaderboard">
    <header><div><p className="wrapped-kicker">Club average</p><h3>{wrappedValue(average?.value, unit)}</h3></div>
      <span>{average?.sample ?? 0} eligible members</span></header>
    <div className="wrapped-leaderboard-rows">{rows.map((row) => {
      const Member = row.titles?.length ? 'button' : 'div';
      const props = row.titles?.length ? { type: 'button', onClick: (event) => onSelect(row.label, row.titles, event.currentTarget) } : {};
      return <Member key={row.source} className="wrapped-leaderboard-row" {...props}>
        <b>{row.label}</b>
        <span className="wrapped-leaderboard-track" aria-hidden="true">
          {row.value != null && <i style={{ width: row.value / max * 100 + '%' }} />}
          {average?.value != null && <em style={{ left: average.value / max * 100 + '%' }} />}
        </span>
        <strong>{wrappedValue(row.value, unit)}</strong>
        <Coverage coverage={row.coverage} />
      </Member>;
    })}</div>
    {average?.value != null && <p className="wrapped-leaderboard-key">Vertical rule marks the eligible club average.</p>}
  </section>;
}

function loadPoster(url) {
  return new Promise((resolve) => {
    const img = new Image();
    const timeout = setTimeout(() => resolve(null), 1500);
    img.crossOrigin = 'anonymous';
    img.onload = () => { clearTimeout(timeout); resolve(img); };
    img.onerror = () => { clearTimeout(timeout); resolve(null); };
    img.src = url;
  });
}

const yearbookPages = {
  overview: { title: 'The founding year', ids: ['catalogue.unique', 'history.films', 'rating.count', 'catalogue.books', 'catalogue.games', 'watchlist.unique',
    'club.unique', 'club.viewing', 'club.loves', 'club.watchlist', 'club.books', 'club.games'] },
  cinema: { title: 'At the movies', ids: ['history.films', 'history.television', 'history.runtime', 'history.dated', 'history.fresh_films', 'club.viewing', 'club.viewing.unique', 'club.runtime'],
    art: ['history.fresh_films', 'history.films', 'club.viewing.unique'] },
  ratings: { title: 'Everyone’s a critic', ids: ['rating.count', 'rating.mean', 'rating.five_stars', 'rating.viewing', 'club.pooled_rating', 'club.member_rating'],
    art: ['rating.five_stars', 'rating.count'] },
  reading: { title: 'Between the covers', ids: ['catalogue.books', 'history.books', 'book.owned', 'book.five_stars', 'book.queue', 'club.books', 'club.read'],
    art: ['book.five_stars', 'history.books', 'catalogue.books', 'club.read', 'club.books'], group: 'authors', comparison: ['history.books', 'catalogue.books'] },
  gaming: { title: 'Press continue', ids: ['catalogue.games', 'history.games', 'game.owned', 'game.five_stars', 'game.queue', 'club.games', 'club.played'],
    art: ['game.five_stars', 'history.games', 'catalogue.games', 'club.played', 'club.games'], group: 'platforms', comparison: ['history.games', 'catalogue.games'] },
  watchlist: { title: 'Unfinished business', ids: ['watchlist.unique', 'watchlist.runtime', 'watchlist.loved', 'watchlist.priority', 'watchlist.both', 'club.watchlist', 'club.watchlist.virtual', 'club.watchlist.explicit', 'club.watchlist.runtime'],
    art: ['watchlist.priority', 'watchlist.unique', 'club.watchlist'] },
  ...Object.fromEntries(Object.entries(awardGroups).map(([group, title]) => ['awards-' + group, { title, awardGroup: group }])),
};

function getYearbook(model, subject, page) {
  const theme = yearbookPages[page];
  const awards = model.awards.filter((award) => award.group === theme.awardGroup);
  if (theme.awardGroup) return { summary: [], rows: awards.map((award) => ({
    id: award.name, label: award.name, text: award.winners.join(' / '), evidence: awardEvidence(award), titles: award.titles ?? [],
  })), artwork: selectArtwork(awards.flatMap((award) => award.titles ?? []), 4) };
  const rows = theme.ids.map((id) => viewMetric(subject, id)).filter((row) => row?.value != null).slice(0, 7);
  const subjectAwards = subject === model ? model.awards.filter((award) => award.titles?.length)
    : model.awards.filter((award) => award.winnerIds?.includes(subject.id));
  const summary = page === 'overview' ? [
    { name: subject.personality?.[0] ?? 'The founding members', text: subject.personality?.[1] ?? model.people.map((person) => person.name).join(' · ') },
    ...subjectAwards.slice(0, 1).map((award) => ({ name: award.name,
      text: subject === model ? award.winners.join(' / ') + ' · ' + awardEvidence(award) : awardEvidence(award) })),
  ] : [];
  const group = subject[theme.group]?.[0];
  if (group) summary.push({ name: group.label, text: wrappedValue(group.value) + (page === 'reading' ? ' books in the collection' : ' games on this platform') });
  if (theme.comparison) {
    const [logged, collected] = theme.comparison.map((id) => memberContributions(model, id));
    const members = logged.length > 1 && logged[0].value > 0 ? logged : collected;
    const member = subject === model ? members[0] : members.find((row) => row.memberId === subject.id);
    if (members.length > 1 && member?.value > 0) {
      summary.push({
        name: subject === model ? members.filter((row) => row.rank === 1).map((row) => row.name).join(' / ') : (member.tied ? 'Tied ' : '') + '#' + member.rank + ' in the club',
        text: member.label + ' · ' + Math.round(member.share) + '% of the eligible members’ total' + (subject === model && member.tied ? ' each' : ''),
      });
    }
  }
  const artwork = theme.art?.flatMap((id) => selectArtwork(viewMetric(subject, id)?.titles ?? [], 3))
    ?? [...subjectAwards.flatMap((award) => award.titles ?? []), ...subject.types.flatMap((type) => selectArtwork(type.titles, 2))];
  const fallback = page === 'ratings' && subject === model ? model.shared.map(({ item }) => item) : [];
  return { rows, summary, artwork: selectArtwork(artwork.length ? artwork : fallback, 4) };
}

const rowValue = (row) => row.text || wrappedValue(row.value, row.unit);
const coverageText = (row) => {
  if (!row.coverage) return row.evidence || '';
  const { observed, eligible, label = 'with data' } = row.coverage;
  return (eligible == null ? observed : observed + ' of ' + eligible) + ' ' + label;
};

async function renderYearbookImage({ layout, title, theme, isAwards, year, rows, summary, artwork, mix, editionLabel }) {
  const canvas = document.createElement('canvas');
  canvas.width = layout === 'portrait' ? 1000 : 1440;
  canvas.height = layout === 'landscape' ? 940 : layout === 'square' ? 1440 : 1350;
  const { width, height } = canvas;
  const ctx = canvas.getContext('2d');
  const colours = { paper: '#fff7e6', ink: '#492f27', dark: '#332224', gold: '#ebbb80', edge: '#dec9af' };
  const margin = 65;
  const content = width - 2 * margin;
  const columns = layout === 'portrait' ? 3 : 4;
  const cell = content / columns;
  const rowHeight = layout === 'landscape' ? 105 : 119;
  const headerHeight = layout === 'landscape' ? 210 : 250;
  const draw = (value, x, y, size, family, colour, measure = content) => {
    ctx.fillStyle = colour;
    ctx.font = size + 'px ' + family;
    ctx.fillText(value, x, y, measure);
  };
  ctx.fillStyle = colours.paper;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = colours.dark;
  ctx.fillRect(0, 0, width, headerHeight);
  ctx.strokeStyle = colours.edge;
  ctx.strokeRect(28, 28, width - 56, height - 56);
  draw('KIT MEDIA ROOM   /   WRAPPED ' + year, margin, 76, 23, 'system-ui', colours.gold);
  draw(title, margin, 151, layout === 'landscape' ? 67 : 74, 'Georgia', colours.paper);
  draw(theme, margin, 190, 27, 'Georgia', colours.gold);
  rows.forEach((row, index) => {
    const x = margin + index % columns * cell;
    const y = headerHeight + 66 + Math.floor(index / columns) * rowHeight;
    draw(rowValue(row), x, y, isAwards ? 28 : 48, 'Georgia', colours.ink, cell - 22);
    draw(row.label, x, y + 27, 18, 'system-ui', colours.ink, cell - 22);
    draw(coverageText(row), x, y + 48, 14, 'system-ui', colours.ink, cell - 22);
  });
  const summaryY = headerHeight + 54 + Math.ceil(rows.length / columns) * rowHeight;
  summary.forEach((entry, index) => {
    const x = margin + index * content / 2;
    draw(entry.name, x, summaryY, 26, 'Georgia', colours.ink, content / 2 - 20);
    draw(entry.text, x, summaryY + 28, 17, 'system-ui', colours.ink, content / 2 - 20);
  });

  const posters = await Promise.all(artwork.map((item) => loadPoster(item.poster_url)));
  const stripTop = Math.max(summaryY + (summary.length ? 63 : 4), height - 415);
  const stripHeight = Math.min(height - stripTop - (mix.length && layout === 'portrait' ? 157 : 112), 300);
  const artWidth = mix.length && layout !== 'portrait' ? content * .62 : content;
  const posterWidth = Math.min(stripHeight * 2 / 3, (artWidth - 36) / 4);
  if (posterWidth > 0) {
    artwork.forEach((item, index) => {
      const x = margin + index * (posterWidth + 12);
      const poster = posters[index];
      ctx.fillStyle = colours.edge;
      ctx.fillRect(x, stripTop, posterWidth, stripHeight);
      if (poster) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, stripTop, posterWidth, stripHeight);
        ctx.clip();
        const scale = Math.max(posterWidth / poster.width, stripHeight / poster.height);
        ctx.drawImage(poster, x + (posterWidth - poster.width * scale) / 2,
          stripTop + (stripHeight - poster.height * scale) / 2, poster.width * scale, poster.height * scale);
        ctx.restore();
      }
      draw(item.title, x, stripTop + stripHeight + 20, 14, 'system-ui', colours.ink, posterWidth);
    });
  }
  if (mix.length) {
    const sideBySide = layout !== 'portrait';
    const x = sideBySide ? margin + content * .67 : margin;
    const y = sideBySide ? stripTop : height - 115;
    const w = sideBySide ? content * .33 : content;
    const total = mix.reduce((sum, entry) => sum + entry.value, 0);
    draw('Media mix', x, y + 20, 22, 'Georgia', colours.ink, w);
    let left = x;
    mix.forEach((entry, index) => {
      const segment = w * entry.value / total;
      ctx.fillStyle = entry.colour;
      ctx.fillRect(left, y + 28, Math.max(0, segment - 2), 8);
      left += segment;
      const labelWidth = sideBySide ? w / 2 : w / mix.length;
      const labelX = x + (sideBySide ? index % 2 : index) * labelWidth;
      const labelY = y + 58 + (sideBySide ? Math.floor(index / 2) : 0) * 24;
      draw(entry.label + ' ' + wrappedValue(entry.value), labelX, labelY, 16, 'system-ui', colours.ink, labelWidth - 6);
    });
  }
  draw(editionLabel.toUpperCase(), margin, height - 53, 17, 'system-ui', colours.ink);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Image encoding failed');
  return { blob, missingArtwork: posters.some((poster) => !poster) };
}

export function Yearbook({ model, club, onFinish, clean, setClean, sample, showTitles, swipeDirection = null }) {
  const subjects = [
    { id: 'club', title: club.name, data: model },
    ...model.people.filter((person) => person.hasCatalogue)
      .map((person) => ({ id: person.id === model.personal?.id ? 'your-year' : person.id,
        title: person.name + (person.id === model.personal?.id ? ' (you)' : ''), data: person })),
  ];
  const [subjectId, setSubjectId] = useState('club');
  const [page, setPage] = useState('overview');
  const [layout, setLayout] = useState('landscape');
  const [message, setMessage] = useState('');
  const screenshotButton = useRef(null);
  const exitScreenshot = useRef(null);
  const enteredScreenshot = useRef(false);
  useLayoutEffect(() => {
    if (clean) {
      enteredScreenshot.current = true;
      exitScreenshot.current?.focus({ preventScroll: true });
      exitScreenshot.current?.closest('.wrapped-room')?.scrollTo(0, 0);
    } else if (enteredScreenshot.current) {
      enteredScreenshot.current = false;
      screenshotButton.current?.focus({ preventScroll: true });
    }
  }, [clean]);

  const [exporting, setExporting] = useState(false);
  const subject = subjects.find((entry) => entry.id === subjectId) || subjects[0];
  const { rows, summary, artwork } = getYearbook(model, subject.data, page);
  const isAwards = Boolean(yearbookPages[page].awardGroup);
  const bookTitle = isAwards || subject.data === model ? club.name : subject.data.name;
  const theme = yearbookPages[page].title;
  const editionLabel = sample ? 'Sample edition' : model.historical ? 'Archived edition' : 'Live edition';
  const mix = page === 'overview' ? subject.data.types.map((entry, index) => ({ ...entry, colour: colours[index % colours.length] })) : [];

  const save = async () => {
    setExporting(true);
    setMessage('');
    try {
      const { blob, missingArtwork } = await renderYearbookImage({ layout, title: bookTitle, theme, isAwards, year: model.year, rows, summary, artwork, mix, editionLabel });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'media-room-wrapped-' + model.year + '-' + (sample ? 'sample-' : '') + page + '.png';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage(missingArtwork ? 'Image saved. Some poster hosts restricted export, so their title captions were used.' : 'Image saved.');
    } catch {
      setMessage('Image export was unavailable. Screenshot view is ready to capture.');
    } finally {
      setExporting(false);
    }
  };
  return <div className={'wrapped-inner wrapped-yearbook' + (clean ? ' is-clean' : '')} data-swipe-direction={swipeDirection || undefined}>
    {!clean && <div className="wrapped-yearbook-tools">
      <h2 className="wrapped-sr-only">The Yearbook</h2>
      <div className="wrapped-yearbook-controls">
        <div className="wrapped-controls">
          <label>Edition<select aria-label="Yearbook edition" value={isAwards ? 'club' : subjectId} disabled={isAwards} onChange={(event) => setSubjectId(event.target.value)}>{subjects.map((entry) =>
            <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select></label>
          <label>Page<select aria-label="Yearbook page" value={page} onChange={(event) => setPage(event.target.value)}>{Object.entries(yearbookPages)
            .filter(([, entry]) => !entry.awardGroup || model.awards.some((award) => award.group === entry.awardGroup)).map(([id, entry]) =>
            <option key={id} value={id}>{entry.title}</option>)}</select></label>
          <label>Layout<select aria-label="Yearbook layout" value={layout} onChange={(event) => setLayout(event.target.value)}>
            <option value="portrait">Portrait</option><option value="landscape">Landscape</option><option value="square">Square</option>
          </select></label>
        </div>
        <div className="wrapped-controls">
          <button ref={screenshotButton} type="button" onClick={() => setClean(true)}>Screenshot view</button>
          <button type="button" className="wrapped-gold" onClick={() => void save()} disabled={exporting || !rows.length}>
            <ImageDown size={16} /> {exporting ? 'Preparing image…' : 'Save as Image'}
          </button>
        </div>
      </div>
      {message && <p role="status">{message}</p>}
    </div>}
    <article className={'wrapped-yearbook-sheet ' + layout} aria-label={bookTitle + ' · ' + theme}>
      <header className="wrapped-book-cover"><p className="wrapped-kicker">Kit Media Room / Wrapped {model.year}</p>
        <h3>{bookTitle}</h3><p className="wrapped-book-subtitle">{theme}</p><span aria-hidden="true">{model.year}</span></header>
      <div className="wrapped-book-body">
        <div className={'wrapped-book-metrics' + (isAwards ? ' is-awards' : '')}>{rows.map((row) => {
          const Metric = !clean && row.titles.length ? 'button' : 'div';
          const props = Metric === 'button' ? { type: 'button', onClick: (event) => showTitles(row.label, row.titles, event.currentTarget) } : {};
          return <Metric key={row.id} {...props}><strong>{rowValue(row)}</strong><span>{row.label}</span>
            {coverageText(row) && <small>{coverageText(row)}</small>}</Metric>;
        })}</div>
        {!rows.length && <p>There are no recorded statistics for this edition and page.</p>}
        {summary.length > 0 && <div className="wrapped-book-notes">{summary.map((entry, index) =>
          <div key={entry.name}>{index === 1 && <Trophy size={16} aria-hidden="true" />}<b>{entry.name}</b><span>{entry.text}</span></div>)}</div>}
        <div className="wrapped-book-features">
        {artwork.length > 0 && <div className="wrapped-book-art">{artwork.map((item) => <figure key={item.poster_url}>
          <img src={item.poster_url} alt="" loading="lazy" decoding="async" onError={(event) => { event.currentTarget.hidden = true; }} />
          <figcaption>{item.title}</figcaption>
        </figure>)}</div>}
        {mix.length > 0 && <section className="wrapped-book-mix"><h4>Media mix</h4>
          <div className="wrapped-book-mix-chart" aria-hidden="true">{mix.map((entry) =>
            <span key={entry.key} style={{ flexGrow: entry.value, background: entry.colour }} />)}</div>
          <ul className="wrapped-book-mix-labels">{mix.map((entry) => <li key={entry.key}>
            <i style={{ background: entry.colour }} aria-hidden="true" />{entry.label} <b>{wrappedValue(entry.value)}</b>
          </li>)}</ul>
        </section>}
        </div>
        <footer>{model.year === 2026 ? 'Founding year' : model.year}<span>{editionLabel}</span></footer>
      </div>
    </article>
    {clean ? <button ref={exitScreenshot} type="button" className="wrapped-clean-exit" onClick={() => setClean(false)}>Exit screenshot view</button>
      : <div className="wrapped-explorer-end"><button type="button" onClick={onFinish}>Exit Wrapped <ArrowRight size={16} /></button></div>}
  </div>;
}
