import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, BookOpen, ChevronLeft, ChevronRight, Clapperboard, Film, Gamepad2, Star, Trophy } from 'lucide-react';
import { Coverage, Timeline } from './WrappedGraphics.jsx';
import { distinctTitles } from './wrapped-programme.js';
import { wrappedValue } from './wrapped-model.js';

export function Poster({ item, PosterImage, eager = false, onOpen, caption = true }) {
  const Icon = item.type === 'book' ? BookOpen : item.type === 'game' ? Gamepad2 : Film;
  return <button type="button" className="wrapped-poster" aria-label={'Open ' + item.title} onClick={(event) => onOpen(item, event.currentTarget)}>
    <span className="wrapped-poster-frame">
      <span className="wrapped-poster-fallback" aria-hidden="true"><Icon size={20} /><span>{item.title}</span></span>
      {item.poster_url && <PosterImage item={item} eager={eager} />}
    </span>
    {caption && <span className="wrapped-poster-caption">{item.title}</span>}
  </button>;
}

export function VirtualShelf({ collection, posterProps }) {
  const { label } = collection;
  const titles = distinctTitles(collection.titles);
  const track = useRef(null);
  const [edges, setEdges] = useState({ start: true, end: true });
  useEffect(() => {
    const node = track.current;
    if (!node) return;
    const sync = () => setEdges({
      start: node.scrollLeft < 2,
      end: node.scrollLeft + node.clientWidth >= node.scrollWidth - 2,
    });
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    node.addEventListener('scroll', sync, { passive: true });
    sync();
    return () => {
      observer.disconnect();
      node.removeEventListener('scroll', sync);
    };
  }, [titles.length]);
  const advance = (direction) => {
    const node = track.current;
    const gap = parseFloat(getComputedStyle(node).columnGap);
    const motion = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    node.scrollBy({ left: direction * (node.clientWidth + gap), behavior: motion ? 'smooth' : 'instant' });
  };
  if (!titles.length) return null;
  return <section className={'wrapped-virtual-shelf' + (collection.filmstrip ? ' is-filmstrip' : '')} aria-label={label}>
    <div className="wrapped-shelf-heading">
      <h3>{label}{collection.filmstrip && <Star size={16} fill="currentColor" aria-hidden="true" />}</h3>
      {!(edges.start && edges.end) && <div className="wrapped-shelf-arrows">
        <button type="button" aria-label={'Previous posters · ' + label} aria-disabled={edges.start} onClick={() => !edges.start && advance(-1)}><ChevronLeft size={17} /></button>
        <button type="button" aria-label={'Next posters · ' + label} aria-disabled={edges.end} onClick={() => !edges.end && advance(1)}><ChevronRight size={17} /></button>
      </div>}
    </div>
    <div className="wrapped-film-frame">
      <div className="wrapped-poster-row" ref={track}>
        {titles.map((item) => <Poster key={item.id} item={item} {...posterProps} />)}
      </div>
    </div>
  </section>;
}

function Count({ value, unit, motion }) {
  const [visible, setVisible] = useState(value);
  useEffect(() => {
    if (!motion || !Number.isInteger(value) || value < 2) return;
    let frame;
    const start = performance.now();
    const tick = (now) => {
      const progress = Math.min((now - start) / 660, 1);
      setVisible(Math.round(value * (1 - (1 - progress) ** 3)));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, motion]);
  return <><span className="wrapped-sr-only">{wrappedValue(value, unit)}</span><span aria-hidden="true">{wrappedValue(motion ? visible : value, unit)}</span></>;
}

function Stat({ metric, motion }) {
  const { label, value, unit, coverage, display } = metric;
  return <div className="wrapped-scene-stat">
    <strong>{display ?? <Count value={value} unit={unit} motion={motion} />}</strong>
    <span>{label}</span><Coverage coverage={coverage} />
  </div>;
}

export function ProgrammeHero({ title, label, edition, copy, artwork = [], year, posterProps, children }) {
  return <div className="wrapped-programme-hero">
    <div className="wrapped-hero-copy">
      <p className="wrapped-kicker">{label}</p>
      {children ? <h1>{title}</h1> : <h2 tabIndex={-1}>{title}</h2>}
      {edition && <p className="wrapped-hero-edition">{edition}</p>}
      <p className="wrapped-hero-description">{copy}</p>
      {children}
    </div>
    <div className="wrapped-hero-art">
      {artwork.length > 0 ? artwork.map((item) => <Poster key={item.id} item={item} {...posterProps} caption={false} />)
        : <Clapperboard className="wrapped-hero-fallback" aria-hidden="true" />}
    </div>
    <span className="wrapped-hero-year" aria-hidden="true">{year}</span>
  </div>;
}

function Scene({ scene, onSelect, posterProps, motion }) {
  const { kind, title, label, copy, metrics = [], notes = [], collection } = scene;
  if (kind === 'opening') return <ProgrammeHero {...scene} posterProps={posterProps} />;
  const heading = <header className="wrapped-scene-head">
    <div className="wrapped-scene-heading"><p className="wrapped-kicker">{label}</p><h2 tabIndex={-1}>{title}</h2>
      {copy && <p>{copy}</p>}
      {notes.length > 0 && <p className="wrapped-taste-notes">{notes.map((note) =>
        <span key={note.id}>{note.label} <b>{note.display}</b></span>)}</p>}</div>
    {metrics.length > 0 && <div className="wrapped-scene-stats">{metrics.map((metric, index) =>
      <Stat key={metric.id} metric={metric} motion={motion && kind === 'count' && index === 0} />)}</div>}
    {kind === 'archives' && <Timeline rows={scene.timeline} onSelect={onSelect} />}
  </header>;
  const preview = (entry) => <VirtualShelf key={entry.label} collection={entry} posterProps={posterProps} />;

  if (kind === 'double' || kind === 'world') return <>{heading}
    {scene.discoveries?.length > 0 && <ul className="wrapped-discoveries">{scene.discoveries.map(({ title, row, value, detail }) =>
      <li key={title}><div><small>{title}</small><b>{row.first} &amp; {row.second}</b></div>
        <div><strong>{wrappedValue(Math.round(value))}%</strong><span>{detail}</span></div></li>)}</ul>}
    <div className="wrapped-double-bill" data-shelves={scene.collections.length}>{scene.collections.map(preview)}</div>
  </>;

  if (kind === 'members') return <>{heading}
    <div className="wrapped-comparison">
      <header><h3>{scene.comparison}</h3><span>{scene.comparisonCount} eligible members · Share of their combined total</span></header>
      <ol className="wrapped-member-cards">{scene.members.map((row) => {
        const change = row.difference == null ? null : Math.round(row.difference);
        return <li key={row.memberId}>
          <div><b>{row.name}</b><small>{row.tied ? 'Tied ' : ''}#{row.rank}</small></div>
          <div><strong>{wrappedValue(row.value, row.unit)}</strong><span>{wrappedValue(Math.round(row.share))}% of total</span></div>
          <i aria-hidden="true" style={{ '--share': row.share + '%' }} />
          {change != null && <small>{row.difference === 0 ? 'At the eligible average' : change === 0 ? 'Within 1% of eligible average'
            : Math.abs(change) + '% ' + (change > 0 ? 'above' : 'below') + ' eligible average'}</small>}
        </li>;
      })}</ol>
    </div>
    {preview(collection)}
  </>;

  if (kind === 'awards') return <>{heading}
    <div className="wrapped-award-reveal">{scene.awards.map((award) => <article key={award.name}>
      {award.titles?.length ? <Poster item={award.titles[0]} {...posterProps} caption={false} />
        : <Trophy className="wrapped-award-mark" aria-hidden="true" />}
      <div><h3>{award.name}</h3><strong>{award.winners.join(' / ')}</strong><p>{award.subtitle}</p><small>{award.evidence}</small></div>
    </article>)}</div>
  </>;

  if (kind === 'credits') return <>{heading}
    {scene.credits && <ul className="wrapped-credits">{scene.credits.map(({ id, name, role, detail }) =>
      <li key={id}><b>{name}</b><span>{role}<small>{detail}</small></span></li>)}</ul>}
    {collection && preview(collection)}
  </>;

  return <>{heading}{preview(collection)}</>;
}

export function Presentation({ scenes, position, setPosition, onContinue, nextChapter, onSelect, posterProps }) {
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const last = position === scenes.length - 1;
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const scene = scenes[position];
  return <div className="wrapped-presentation">
    <div className="wrapped-scene-controls">
      <button type="button" aria-disabled={!position} aria-label="Previous scene" onClick={() => position > 0 && setPosition(position - 1)}><ArrowLeft size={17} /><span>Previous</span></button>
      <div className="wrapped-reel-progress" role="progressbar" aria-label="Scene progress" aria-valuenow={position + 1} aria-valuemin={1} aria-valuemax={scenes.length}>
        {scenes.map((scene, index) => <i key={scene.kind + index} data-state={index === position ? 'current' : index < position ? 'seen' : 'later'} />)}
      </div>
      <span className="wrapped-progress-count">{position + 1} / {scenes.length}</span>
      <button className="wrapped-gold" type="button" onClick={last ? onContinue : () => setPosition(position + 1)}>
        {last ? nextChapter : 'Next'} <ArrowRight size={17} />
      </button>
    </div>
    <div aria-live="polite"><article key={position} className={'wrapped-scene scene-' + scene.kind} data-theme={scene.theme}>
      <Scene scene={scene} onSelect={onSelect} posterProps={posterProps} motion={!reducedMotion} />
    </article></div>
  </div>;
}
