import { useEffect, useLayoutEffect, useRef } from 'react';
import { directionalTarget } from './navigation.js';

const CONTROL = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], textarea:not([disabled])';
const DIALOG = '.wrapped-room, .media-drawer, .account-dialog, .fight-club-dialog, .media-edit-dialog';
const REMOTE_REPEAT_MS = 95;
const POSTER_REPEAT_MS = 65;

function visible(element) {
  return !element.closest('[inert], [hidden]') && element.getClientRects().length > 0
    && getComputedStyle(element).visibility !== 'hidden';
}

export function visibleControls(container) {
  return [...(container?.querySelectorAll(CONTROL) || [])].filter(visible);
}

// The ordered panels follow DOM order, including the header and footer.
// Inspect only the path to the next eligible control, even across containers.
function adjacentControl(scope, active, direction) {
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT, {
    acceptNode: (node) => node.matches(CONTROL) && visible(node)
      ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
  });
  if (!scope.contains(active) || !active.matches(CONTROL) || !visible(active)) return walker.nextNode();
  walker.currentNode = active;
  return direction === 'Down' ? walker.nextNode() : walker.previousNode();
}

export function focusControl(element) {
  element?.focus({ preventScroll: true });
  element?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function point(element) {
  const { x, y, width, height } = element.getBoundingClientRect();
  return { element, x: x + width / 2, y: y + height / 2, width, height };
}

function searchControlPoints(scope, active) {
  const grid = scope.querySelector('.tv-results-grid');
  if (!grid?.childElementCount) return null;
  // Each column has the same x and button size all the way down. A more distant
  // row in that column cannot beat the nearest one on the same side of the origin.
  // Find the crossing by live coordinates, including when a scrolled header has focus.
  const rows = grid.children;
  const origin = point(active);
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (rows[mid].getBoundingClientRect().bottom < origin.y) low = mid + 1;
    else high = mid;
  }
  const header = [scope.querySelector('.tv-search-header'), scope.querySelector('.tv-search-fields')].flatMap(visibleControls);
  const candidates = header.map(point);
  // Include the preceding full row if the final row is incomplete.
  for (let i = Math.max(0, low - 2); i < Math.min(rows.length, low + 2); i++) {
    for (const button of rows[i].querySelectorAll('.tv-poster-open')) candidates.push(point(button));
  }
  return candidates;
}

function drawerDownTarget(active, controls) {
  if (active.closest('.drawer-status-actions')) {
    return controls.find((control) => control.matches('.drawer-social-trigger'))
      || controls.find((control) => control.matches('.drawer-watch-providers h2 button'));
  }
  if (active.matches('.drawer-social-trigger')) {
    return controls.find((control) => control.matches('.drawer-watch-providers h2 button'));
  }
}

export function useRemote({ root, modalOpen, layer, orderedLayer, onBack, onDirection, focus, restoreFocus, canRepeatWithinSet, confirmPending }) {
  const current = useRef(null);
  const lastMoveAt = useRef(-Infinity);
  const previousDialog = useRef(null);
  current.current = { modalOpen, layer, orderedLayer, onBack, onDirection, focus, restoreFocus, canRepeatWithinSet, confirmPending };
  const findDialog = () => [...(root.current?.closest('.tv-shell')?.querySelectorAll(DIALOG) || [])].at(-1);

  useLayoutEffect(() => {
    const dialog = modalOpen ? findDialog() : null;
    if (dialog && (dialog !== previousDialog.current || !dialog.contains(document.activeElement))) focusControl(visibleControls(dialog)[0]);
    if (!dialog) restoreFocus();
    previousDialog.current = dialog;
  });

  useEffect(() => {
    const pushGuard = () => {
      if (!window.history.state?.mediaRoomTv) {
        window.history.pushState({ ...window.history.state, mediaRoomTv: true }, '', window.location.href);
      }
    };
    pushGuard();
    const handleHistory = () => {
      if (window.history.state?.mediaRoomTv) return;
      pushGuard();
      if (!current.current.modalOpen) current.current.onBack();
    };
    const handleKey = (event) => {
      const { modalOpen, layer, orderedLayer, onDirection, onBack, focus, restoreFocus, canRepeatWithinSet, confirmPending } = current.current;
      const active = document.activeElement;
      if (active?.closest('.wrapped-room')) {
        if (event.key === 'Select' && !event.repeat && active.matches('button, a[href]')) {
          event.preventDefault();
          active.click();
        }
        if (event.key !== 'Tab') return;
      }
      const inText = active?.matches('input:not([readonly]), textarea');
      if (event.key === 'Escape' || event.key === 'BrowserBack' || event.key === 'GoBack'
        || (event.key === 'Backspace' && !inText)) {
        if (modalOpen && event.key === 'Escape') return; // The existing drawer/account dismisses itself.
        event.preventDefault();
        event.stopImmediatePropagation();
        if (modalOpen) window.history.back();
        else onBack();
        return;
      }
      if (event.key === 'Enter' && event.repeat && !inText) {
        event.preventDefault();
        return;
      }
      if (!event.repeat && !inText && !modalOpen && !layer && (event.key === 'Enter' || event.key === 'Select')
        && confirmPending(active)) {
        event.preventDefault();
        return;
      }
      if (event.key === 'Select' && !event.repeat && active?.matches(CONTROL)) {
        event.preventDefault();
        active.click();
        return;
      }
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      const direction = event.key.slice(5);
      if (inText && (!modalOpen || direction === 'Left' || direction === 'Right' || event.isComposing)) return;
      event.preventDefault();
      const now = performance.now();
      const elapsed = now - lastMoveAt.current;
      if (event.repeat && elapsed < REMOTE_REPEAT_MS
        && (elapsed < POSTER_REPEAT_MS || modalOpen || layer || !canRepeatWithinSet(direction, focus.current))) return;
      lastMoveAt.current = now;
      if (!modalOpen && !layer && onDirection(direction, focus.current)) return;
      const scope = modalOpen ? findDialog() : layer?.current;
      if (orderedLayer && !modalOpen && scope && (direction === 'Up' || direction === 'Down')) {
        focusControl(adjacentControl(scope, active, direction));
        return;
      }
      const searchPoints = scope?.matches('.tv-search-layer') ? searchControlPoints(scope, active) : null;
      const controls = searchPoints ? searchPoints.map(({ element }) => element) : visibleControls(scope);
      if (!controls.includes(active)) {
        if (controls.length) focusControl(controls[0]);
        else if (!modalOpen) restoreFocus();
        return;
      }
      const section = direction === 'Down' && scope?.matches('.media-drawer') ? drawerDownTarget(active, controls) : null;
      let next = section;
      if (!next) {
        const origin = searchPoints ? searchPoints[controls.indexOf(active)] : point(active);
        const candidates = searchPoints ? searchPoints.filter(({ element }) => element !== active) : controls.filter((node) => node !== active).map(point);
        next = directionalTarget(origin, candidates, direction);
      }
      if (next) focusControl(next);
      else if (scope && (direction === 'Down' || direction === 'Up')) {
        const scrollable = scope.querySelector('.account-dialog-body, [data-tv-scroll]') || scope;
        scrollable.scrollBy({ top: scrollable.clientHeight * (direction === 'Down' ? .28 : -.28) });
      }
    };
    window.addEventListener('keydown', handleKey, true);
    window.addEventListener('popstate', handleHistory);
    return () => {
      window.removeEventListener('keydown', handleKey, true);
      window.removeEventListener('popstate', handleHistory);
    };
  }, []);
}
