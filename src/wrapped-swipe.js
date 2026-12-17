export const WRAPPED_CHAPTER_ORDER = ['personal', 'club', 'explorer', 'yearbook'];
export const WRAPPED_MOBILE_SWIPE_QUERY = '(max-width: 760px), (hover: none) and (pointer: coarse) and (max-width: 980px)';
export const WRAPPED_SWIPE_AXIS_LOCK_PX = 10;
export const WRAPPED_SWIPE_MIN_DISTANCE_PX = 56;
export const WRAPPED_SWIPE_MAX_VERTICAL_PX = 120;
export const WRAPPED_SWIPE_HORIZONTAL_RATIO = 1.5;

export const WRAPPED_SWIPE_EXCLUDED_SELECTOR = [
  '.poster-track',
  '.wrapped-timeline',
  '.wrapped-columns-scroll',
  '.wrapped-table-scroll',
  '.wrapped-calendar',
  '.wrapped-donut',
  '.wrapped-bars',
  '.wrapped-leaderboard',
  '.wrapped-genre-tiles',
  '.wrapped-chapter-header',
  '.wrapped-controls',
  '.wrapped-explorer-topics',
  '.wrapped-shelf-layer',
  '.wrapped-details',
  'select',
  'input',
  'textarea',
].join(', ');

export function isWrappedMobileSwipeViewport(matchMedia = globalThis.window?.matchMedia?.bind(globalThis.window)) {
  return Boolean(matchMedia?.(WRAPPED_MOBILE_SWIPE_QUERY)?.matches);
}

export function shouldIgnoreWrappedSwipeTarget(
  target,
  boundary = null,
  getComputedStyleFn = globalThis.window?.getComputedStyle,
) {
  const element = target?.nodeType === 1 ? target : target?.parentElement;
  if (!element) return false;
  if (typeof element.closest === 'function' && element.closest(WRAPPED_SWIPE_EXCLUDED_SELECTOR)) {
    return true;
  }

  let node = element;
  while (node && node !== boundary) {
    if (node.scrollWidth > node.clientWidth + 1) {
      const overflowX = getComputedStyleFn?.(node)?.overflowX || '';
      if (overflowX === 'auto' || overflowX === 'scroll' || overflowX === 'overlay') {
        return true;
      }
    }
    node = node.parentElement;
  }

  return false;
}

export function lockWrappedSwipeAxis(dx, dy) {
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (Math.max(absX, absY) < WRAPPED_SWIPE_AXIS_LOCK_PX) return null;
  if (absX >= WRAPPED_SWIPE_AXIS_LOCK_PX && absX >= absY * WRAPPED_SWIPE_HORIZONTAL_RATIO) {
    return 'horizontal';
  }
  return 'vertical';
}

export function evaluateWrappedSwipe({ dx, dy, lockedAxis = null }) {
  if (lockedAxis === 'vertical') return null;
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absX < WRAPPED_SWIPE_MIN_DISTANCE_PX) return null;
  if (absY > WRAPPED_SWIPE_MAX_VERTICAL_PX) return null;
  if (absX < absY * WRAPPED_SWIPE_HORIZONTAL_RATIO) return null;
  return dx < 0 ? 'next' : 'prev';
}

export function resolveWrappedSwipeStep({ view, positions = {}, sceneCounts = {} }, direction) {
  const chapterIndex = WRAPPED_CHAPTER_ORDER.indexOf(view);
  if (chapterIndex < 0 || (direction !== 'next' && direction !== 'prev')) return null;

  const currentCount = Math.max(0, Number(sceneCounts[view]) || 0);
  const currentPosition = currentCount > 0
    ? Math.max(0, Math.min(Number(positions[view]) || 0, currentCount - 1))
    : 0;

  if (direction === 'next') {
    if (currentCount > 0 && currentPosition < currentCount - 1) {
      return { view, position: currentPosition + 1 };
    }
    if (chapterIndex < WRAPPED_CHAPTER_ORDER.length - 1) {
      const nextView = WRAPPED_CHAPTER_ORDER[chapterIndex + 1];
      const nextCount = Math.max(0, Number(sceneCounts[nextView]) || 0);
      return { view: nextView, position: nextCount > 0 ? 0 : null };
    }
    return null;
  }

  if (currentCount > 0 && currentPosition > 0) {
    return { view, position: currentPosition - 1 };
  }
  if (chapterIndex > 0) {
    const prevView = WRAPPED_CHAPTER_ORDER[chapterIndex - 1];
    const prevCount = Math.max(0, Number(sceneCounts[prevView]) || 0);
    return { view: prevView, position: prevCount > 0 ? prevCount - 1 : null };
  }
  return null;
}
