import { useState } from 'react';
import { Clapperboard, ImageDown } from 'lucide-react';
import { wrappedValue } from './wrapped-model.js';

export function Artwork({ titles = [], limit = 6, className = '', decorative = false }) {
  const distinct = [...new Map(titles.filter((item) => item.poster_url).map((item) => [item.poster_url, item])).values()];
  const count = Math.min(limit, distinct.length);
  const posters = Array.from({ length: count }, (_, index) => distinct[Math.floor(index * distinct.length / count)]);
  return <div className={'wrapped-artwork ' + className} aria-hidden={decorative || undefined}>
    {posters.length ? posters.map((item) => <img key={item.poster_url} src={item.poster_url} alt={decorative ? '' : item.title}
      decoding="async" loading={decorative ? 'eager' : 'lazy'} onError={(event) => { event.currentTarget.hidden = true; }} />)
      : <div className="wrapped-artwork-mark" aria-hidden="true"><Clapperboard /></div>}
  </div>;
}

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
        ? <button type="button" className="wrapped-bar" key={row.label ?? row.year} onClick={() => onSelect(row.label ?? String(row.year), row.titles)}>{body}</button>
        : <div className="wrapped-bar" key={row.label ?? row.year}>{body}</div>;
    })}
  </div>;
}

const colours = ['#6f432f', '#a16c50', '#c59b7c', '#897665', '#d9c4ad'];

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
      <button key={row.key} type="button" onClick={() => onSelect(row.label, row.titles)}><i style={{ background: colours[index % colours.length] }} />{row.label}<b>{row.value}</b></button>)}</div>
  </div>;
}

export function Timeline({ rows, onSelect }) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  if (!rows.length) return null;
  return <div className="wrapped-timeline" aria-label="Recorded film viewings by year">
    {rows.map((row) => <button key={row.year} type="button" disabled={!row.titles.length}
      onClick={() => onSelect(String(row.year), row.titles)}><b>{row.value}</b><i aria-hidden="true" style={{ '--height': row.value / max }} /><span>{row.year}</span></button>)}
  </div>;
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

export function Yearbook({ model, club, onBack, onFinish, sample }) {
  const subjects = [
    { id: 'club', title: club.name, metrics: model.metrics },
    ...model.people.filter((person) => person.hasCatalogue).map((person) => ({ id: person.id, title: person.name, metrics: person.metrics })),
  ];
  const [subjectId, setSubjectId] = useState('club');
  const [page, setPage] = useState('overview');
  const [layout, setLayout] = useState('portrait');
  const [clean, setClean] = useState(false);
  const [message, setMessage] = useState('');
  const [exporting, setExporting] = useState(false);
  const subject = subjects.find((entry) => entry.id === subjectId) || subjects[0];
  const sections = {
    overview: ['catalogue.unique', 'history.films', 'rating.count', 'catalogue.books', 'catalogue.games', 'watchlist.unique', 'club.unique', 'club.viewing', 'club.loves', 'club.watchlist'],
    cinema: ['history.films', 'history.television', 'history.runtime', 'history.dated', 'history.fresh_films', 'club.viewing', 'club.viewing.unique', 'club.runtime'],
    ratings: ['rating.count', 'rating.mean', 'rating.five_stars', 'rating.viewing', 'club.pooled_rating', 'club.member_rating'],
    worlds: ['catalogue.books', 'history.books', 'catalogue.games', 'history.games', 'catalogue.owned', 'club.books', 'club.games'],
    watchlist: ['watchlist.unique', 'watchlist.runtime', 'watchlist.loved', 'watchlist.priority', 'watchlist.both', 'club.watchlist', 'club.watchlist.virtual', 'club.watchlist.explicit', 'club.watchlist.runtime'],
    awards: [],
  };
  const sectionNames = { overview: 'The founding year', cinema: 'At the movies', ratings: 'Everyone’s a critic', worlds: 'Beyond cinema', watchlist: 'Unfinished business', awards: 'Club awards' };
  const metrics = page === 'awards' ? model.awards.slice(0, 6).map((award) => ({
    id: award.name, label: award.name, text: award.winners.join(' / '), titles: [{ poster_url: award.poster, title: award.name }],
  })) : subject.metrics.filter((row) => sections[page].includes(row.id) && row.value !== null).slice(0, 6);
  const titles = metrics.flatMap((row) => row.titles || []);
  const bookTitle = page === 'awards' ? club.name : subject.title;
  const escapeClean = (event) => { if (event.key === 'Escape' && clean) { event.stopPropagation(); setClean(false); } };

  const save = async () => {
    setExporting(true);
    setMessage('');
    try {
      const canvas = document.createElement('canvas');
      canvas.width = layout === 'portrait' ? 900 : 1440;
      canvas.height = layout === 'landscape' ? 960 : layout === 'square' ? 1440 : 1300;
      const ctx = canvas.getContext('2d');
      const { width, height } = canvas;
      ctx.fillStyle = '#f7f1e7';
      ctx.fillRect(0, 0, width, height);
      ctx.strokeStyle = '#c8ad95';
      ctx.lineWidth = 2;
      ctx.strokeRect(30, 30, width - 60, height - 60);
      ctx.fillStyle = '#6f432f';
      ctx.font = 'bold 20px system-ui';
      ctx.fillText('KIT MEDIA ROOM  /  WRAPPED 2026', 66, 90, width - 132);
      ctx.fillStyle = '#6f432f';
      ctx.font = '72px Georgia';
      ctx.fillText(bookTitle, 66, 180, width - 132);
      ctx.font = '34px Georgia';
      ctx.fillText(sectionNames[page], 66, 234, width - 132);
      const artworks = [...new Set(titles.map((item) => item.poster_url).filter(Boolean))].slice(0, 5);
      const posters = (await Promise.all(artworks.map(loadPoster))).filter(Boolean);
      const columns = layout === 'portrait' ? 2 : 3;
      const columnWidth = (width - 132) / columns;
      const rowHeight = height > 1000 ? 145 : 105;
      metrics.forEach((row, index) => {
        const x = 66 + index % columns * columnWidth;
        const y = 340 + Math.floor(index / columns) * rowHeight;
        ctx.fillStyle = '#6f432f';
        ctx.font = '50px Georgia';
        ctx.fillText(row.text || wrappedValue(row.value, row.unit), x, y, columnWidth - 24);
        ctx.fillStyle = '#352a22';
        ctx.font = '22px system-ui';
        ctx.fillText(row.label, x, y + 38, columnWidth - 24);
        if (row.coverage) {
          const { observed, eligible, label = 'with data' } = row.coverage;
          ctx.font = '17px system-ui';
          ctx.fillText((eligible == null ? observed : observed + ' of ' + eligible) + ' ' + label, x, y + 65, columnWidth - 24);
        }
      });
      const stripHeight = Math.min(300, height * .26);
      const posterWidth = Math.min(stripHeight * .68, (width - 150) / Math.max(1, posters.length));
      posters.forEach((poster, index) => {
        const x = 66 + index * (posterWidth + 12);
        const y = height - 95 - stripHeight;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, posterWidth, stripHeight);
        ctx.clip();
        const scale = Math.max(posterWidth / poster.width, stripHeight / poster.height);
        ctx.drawImage(poster, x + (posterWidth - poster.width * scale) / 2, y + (stripHeight - poster.height * scale) / 2, poster.width * scale, poster.height * scale);
        ctx.restore();
      });
      ctx.fillStyle = '#6f432f';
      ctx.font = '18px system-ui';
      ctx.fillText(sample ? 'SAMPLE EDITION  •  FICTIONAL DATA' : 'FOUNDING YEAR  •  LIVE EDITION', 66, height - 55);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Image encoding failed');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'media-room-wrapped-2026-' + (sample ? 'sample-' : '') + page + '.png';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage(posters.length < artworks.length ? 'Image saved. Some poster hosts did not permit image export.' : 'Image saved.');
    } catch {
      setMessage('Image export was unavailable. Screenshot view is ready to capture.');
    } finally {
      setExporting(false);
    }
  };

  return <div className={'wrapped-inner wrapped-yearbook' + (clean ? ' is-clean' : '')} onKeyDown={escapeClean}>
    <div className="wrapped-yearbook-tools">
      <div className="wrapped-section-nav"><button data-wrapped-focus type="button" onClick={onBack}>← Behind the Numbers</button><button className="wrapped-gold" type="button" onClick={onFinish}>Finish Wrapped</button></div>
      <h2>The Yearbook</h2>
      <div className="wrapped-controls">
        <label>Edition<select aria-label="Edition" value={subjectId} onChange={(event) => setSubjectId(event.target.value)}>{subjects.map((entry) =>
          <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select></label>
        <label>Page<select aria-label="Page" value={page} onChange={(event) => setPage(event.target.value)}>{Object.entries(sectionNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <label>Layout<select aria-label="Layout" value={layout} onChange={(event) => setLayout(event.target.value)}>
          <option value="portrait">Portrait</option><option value="landscape">Landscape</option><option value="square">Square</option>
        </select></label>
      </div>
      <div className="wrapped-controls">
        <button type="button" className="wrapped-gold" onClick={() => void save()} disabled={exporting || !metrics.length}><ImageDown size={16} /> {exporting ? 'Preparing image…' : 'Save as Image'}</button>
        <button type="button" onClick={() => setClean(true)}>Screenshot view</button>
      </div>
      {message && <p role="status">{message}</p>}
    </div>
    <article className={'wrapped-yearbook-sheet ' + layout}>
      <p className="wrapped-kicker">Kit Media Room / Wrapped 2026</p>
      <h3>{bookTitle}</h3>
      <p className="wrapped-book-subtitle">{sectionNames[page]}</p>
      <div className="wrapped-book-metrics">{metrics.map((row) =>
        <div key={row.id}><strong>{row.text || wrappedValue(row.value, row.unit)}</strong><span>{row.label}</span><Coverage coverage={row.coverage} /></div>)}</div>
      {!metrics.length && <p>There are no recorded statistics for this edition and page.</p>}
      <Artwork titles={titles} limit={5} decorative />
      <footer>Founding year <span>2026 / {sample ? 'Sample edition' : 'Live edition'}</span></footer>
    </article>
    {clean && <button autoFocus type="button" className="wrapped-clean-exit" onClick={() => setClean(false)}>Exit screenshot view</button>}
  </div>;
}
