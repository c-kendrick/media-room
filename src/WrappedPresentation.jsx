import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Clapperboard, Film, Pause, Play, Star, Trophy } from 'lucide-react';
import { Coverage, Timeline } from './WrappedGraphics.jsx';
import { awardEvidence } from './wrapped-programme.js';
import { wrappedValue } from './wrapped-model.js';

export function Poster({ item, PosterImage, eager = false, onOpen, caption = true }) {
  return <button type="button" className="wrapped-poster" aria-label={'Open ' + item.title} onClick={(event) => onOpen(item, event.currentTarget)}>
    <span className="wrapped-poster-frame">
      <span className="wrapped-poster-fallback" aria-hidden="true"><Film size={20} /><span>{item.title}</span></span>
      {item.poster_url && <PosterImage item={item} eager={eager} />}
    </span>
    {caption && <span className="wrapped-poster-caption">{item.title}</span>}
  </button>;
}

export function VirtualShelf({ collection, onSelect, posterProps, limit = 5, hideHeading = false }) {
  const { label, titles } = collection;
  const preview = [...titles.filter((item) => item.poster_url), ...titles.filter((item) => !item.poster_url)].slice(0, limit);
  return <section className="wrapped-virtual-shelf" aria-label={label}>
    <div className="wrapped-shelf-heading">
      {!hideHeading && <h3>{label}</h3>}
      {titles.length > 3 && <button className={titles.length <= preview.length ? 'wrapped-mobile-all' : undefined} type="button" onClick={(event) => onSelect(label, titles, event.currentTarget)}>
        All {wrappedValue(titles.length)} <ArrowRight size={15} />
      </button>}
    </div>
    <div className="wrapped-poster-row" style={{ '--poster-count': limit }}>
      {preview.map((item) => <Poster key={item.id} item={item} {...posterProps} />)}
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
  return <><span className="wrapped-sr-only">{wrappedValue(value, unit)}</span><span aria-hidden="true">{wrappedValue(visible, unit)}</span></>;
}

function Stat({ metric, onSelect, hero = false, motion }) {
  const { label, titles, value, unit, coverage } = metric;
  const content = <><strong>{hero ? <Count value={value} unit={unit} motion={motion} /> : wrappedValue(value, unit)}</strong>
    <span>{label}{titles.length > 0 && <ArrowRight size={14} aria-hidden="true" />}</span><Coverage coverage={coverage} /></>;
  return titles.length ? <button className="wrapped-scene-stat" type="button" onClick={(event) => onSelect(label, titles, event.currentTarget)}>{content}</button>
    : <div className="wrapped-scene-stat">{content}</div>;
}

export function ProgrammeHero({ title, label, edition, copy, artwork = [], year, posterProps, children }) {
  return <div className="wrapped-programme-hero">
    <div className="wrapped-hero-copy">
      <div className="home-accent-bar" aria-hidden="true" />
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
  const { kind, title, label, copy, metrics = [], collection } = scene;
  if (kind === 'opening') return <ProgrammeHero {...scene} posterProps={posterProps} />;
  const heading = <header className="wrapped-scene-heading"><p className="wrapped-kicker">{label}</p><h2 tabIndex={-1}>{title}</h2>
    {copy && <p>{copy}</p>}</header>;
  const statLine = (rows) => rows.length > 0 && <div className="wrapped-scene-stats">{rows.map((metric) =>
    <Stat key={metric.id} metric={metric} onSelect={onSelect} />)}</div>;
  const preview = (entry, limit, hideHeading = false) => <VirtualShelf key={entry.label} collection={entry} limit={limit} hideHeading={hideHeading} posterProps={posterProps} onSelect={onSelect} />;
  const [first, ...other] = metrics;

  if (kind === 'count') return <>{heading}
    <div className="wrapped-count-body">
      {first && <div className="wrapped-count-hero"><Stat metric={first} hero motion={motion} onSelect={onSelect} /></div>}
      {statLine(other)}
    </div>
    {collection.titles.length > 0 && <div className="wrapped-count-shelf">{preview(collection, 5)}</div>}
  </>;

  if (kind === 'spotlight') return <div className="wrapped-spotlight">
    <div className="wrapped-spotlight-art"><Poster item={scene.item} {...posterProps} eager caption={false} /></div>
    <div>{heading}<strong className="wrapped-spotlight-number">{scene.highlight}</strong>
      {collection.titles.length > 1 && <button type="button" onClick={(event) => onSelect(collection.label, collection.titles, event.currentTarget)}>
        {collection.label} <ArrowRight size={16} />
      </button>}
    </div>
  </div>;

  if (kind === 'double') return <>{heading}
    <div className="wrapped-double-bill">{scene.collections.map((entry) => preview(entry, 3))}</div>
    {statLine(metrics)}
  </>;

  if (kind === 'members') return <>{heading}
    <div className="wrapped-member-cards">{scene.members.map((metric) => <Stat key={metric.label} metric={metric} onSelect={onSelect} />)}</div>
    {statLine(metrics)}
    {preview(collection, 5)}
  </>;

  if (kind === 'archives') return <>{heading}<Timeline rows={scene.timeline} onSelect={onSelect} /></>;

  if (kind === 'awards') return <>{heading}
    <div className="wrapped-award-reveal">{scene.awards.map((award) => <article key={award.name}>
      {award.titles?.length ? <Poster item={award.titles[0]} {...posterProps} caption={false} />
        : <Trophy className="wrapped-award-mark" aria-hidden="true" />}
      <div><h3>{award.name}</h3><strong>{award.winners.join(' / ')}</strong><p>{awardEvidence(award)}</p></div>
    </article>)}</div>
    <button type="button" onClick={(event) => onSelect(collection.label, [], event.currentTarget, 'awards')}>{collection.label} <ArrowRight size={16} /></button>
  </>;

  if (kind === 'credits') return <>{heading}
    {scene.credits && <ul className="wrapped-credits">{scene.credits.map(({ id, name, role }) =>
      <li key={id}><b>{name}</b><span>{role}</span></li>)}</ul>}
    {collection && <button type="button" onClick={(event) => onSelect(collection.label, collection.titles, event.currentTarget)}>
      {collection.label} <ArrowRight size={16} />
    </button>}
  </>;

  return <>{heading}
    {scene.stars && <div className="wrapped-ovation" aria-label="Five stars">{Array.from({ length: 5 }, (_, index) =>
      <Star key={index} style={{ '--star-index': index }} fill="currentColor" aria-hidden="true" />)}</div>}
    {statLine(metrics)}
    {preview(collection, 5, kind === 'filmstrip')}
  </>;
}

export function Presentation({ scenes, position, setPosition, onContinue, nextChapter, onSelect, posterProps, paused, tv }) {
  const [playing, setPlaying] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const sceneRef = useRef(null);
  const last = position === scenes.length - 1;
  const auto = playing && !last && !paused;
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (!auto) return;
    const timer = setTimeout(() => {
      if (document.hidden || sceneRef.current?.contains(document.activeElement)) {
        setPlaying(false);
        return;
      }
      setPosition(position + 1);
    }, 11000);
    return () => clearTimeout(timer);
  }, [auto, position, setPosition]);
  const go = (index, event) => {
    setPlaying(false);
    // Keep the TV remote on a usable control when Previous or Next reaches an endpoint.
    const focused = event.currentTarget;
    setPosition(index);
    if (index === 0 && focused.dataset.direction === 'previous') {
      requestAnimationFrame(() => focused.parentElement?.querySelector('[data-direction="next"]')?.focus({ preventScroll: true }));
    }
  };

  return <div className="wrapped-presentation">
    <div className="wrapped-scene-controls">
      <div className="wrapped-reel-progress" role="progressbar" aria-label="Scene progress" aria-valuenow={position + 1} aria-valuemin={1} aria-valuemax={scenes.length}>
        {scenes.map((scene, index) => <i key={scene.kind + index} data-state={index === position ? 'current' : index < position ? 'seen' : 'later'} />)}
      </div>
      <span className="wrapped-progress-count">{position + 1} / {scenes.length}</span>
      <div className="wrapped-show-controls">
        <button type="button" data-direction="previous" disabled={!position} aria-label="Previous scene" onClick={(event) => go(position - 1, event)}><ArrowLeft size={17} /><span>Previous</span></button>
        <button type="button" aria-pressed={playing && !last} disabled={last} onClick={() => setPlaying((value) => !value)}>
          {playing && !last ? <Pause size={16} /> : <Play size={16} />}{playing && !last ? 'Pause' : 'Autoplay'}
        </button>
        {last ? <button className="wrapped-gold" type="button" onClick={onContinue}>{nextChapter} <ArrowRight size={17} /></button>
          : <button className="wrapped-gold" type="button" data-direction="next" onClick={(event) => go(position + 1, event)}>Next <ArrowRight size={17} /></button>}
      </div>
    </div>
    <article key={position} ref={sceneRef} className={'wrapped-scene scene-' + scenes[position].kind}
      aria-live={auto ? 'off' : 'polite'} onPointerDown={() => playing && setPlaying(false)}>
      <Scene scene={scenes[position]} onSelect={onSelect} posterProps={posterProps} motion={!tv && !reducedMotion} />
    </article>
  </div>;
}
