import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp } from 'lucide-react';

function scrollBehavior() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
}

function focusWithoutScrolling(target) {
  if (!target) return;
  target.tabIndex = -1;
  target.focus({ preventScroll: true });
}

export function ClubSectionNavigation({ links, heroRef, headerSlot }) {
  const heroNav = useRef(null);
  const headerNav = useRef(null);
  const focusId = useRef(null);
  const docked = useRef(false);
  const [inHeader, setInHeader] = useState(false);
  const [tooltipDismissed, setTooltipDismissed] = useState(false);
  const tooltipId = useId();

  useLayoutEffect(() => {
    const hero = heroRef.current;
    const header = headerSlot?.closest('.topbar');
    if (!hero || !header) return;

    let frame;
    const sync = () => {
      const next = hero.getBoundingClientRect().bottom <= header.getBoundingClientRect().bottom;
      if (next === docked.current) return;
      const currentNav = docked.current ? headerNav.current : heroNav.current;
      focusId.current = currentNav?.contains(document.activeElement)
        ? document.activeElement.dataset.clubSection
        : null;
      docked.current = next;
      setInHeader(next);
    };
    const schedule = () => {
      if (frame !== undefined) return;
      frame = window.requestAnimationFrame(() => {
        frame = undefined;
        sync();
      });
    };

    sync();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(hero);
    observer.observe(header);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      observer.disconnect();
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, [headerSlot, heroRef]);

  useLayoutEffect(() => {
    if (!focusId.current) return;
    const nav = inHeader ? headerNav.current : heroNav.current;
    nav?.querySelector(`[data-club-section="${CSS.escape(focusId.current)}"]`)?.focus({ preventScroll: true });
    focusId.current = null;
  }, [inHeader]);

  const openSection = (id) => {
    const target = document.getElementById(id);
    focusWithoutScrolling(target);
    target?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
  };
  const returnToTop = () => {
    focusWithoutScrolling(heroRef.current?.querySelector('h1'));
    window.scrollTo({ top: 0, behavior: scrollBehavior() });
  };
  const buttons = links.map(({ id, label }) => (
    <button key={id} type="button" data-club-section={id} onClick={() => openSection(id)}>{label}</button>
  ));

  return <>
    <nav ref={heroNav} className="club-section-nav" aria-label="Club page sections" inert={inHeader}>{buttons}</nav>
    {headerSlot && createPortal(
      <>
        <nav ref={headerNav} className="club-section-nav club-section-nav-sticky" aria-label="Club page sections" inert={!inHeader}>
          <button type="button" className="club-return-top" aria-label="Return to top" aria-describedby={tooltipId}
            onFocus={() => setTooltipDismissed(false)} onPointerEnter={() => setTooltipDismissed(false)}
            onKeyDown={(event) => { if (event.key === 'Escape') setTooltipDismissed(true); }} onClick={returnToTop}>
            <ArrowUp size={17} aria-hidden="true" />
          </button>
          {buttons}
        </nav>
        <span id={tooltipId} role="tooltip" className="club-return-top-tooltip" hidden={tooltipDismissed}>
          Scroll to the top of Home
        </span>
      </>,
      headerSlot,
    )}
  </>;
}
