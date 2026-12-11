import { useEffect, useLayoutEffect, useRef } from 'react';
import { directionalTarget } from './navigation.js';

const CONTROL = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], textarea:not([disabled])';
const DIALOG = '.media-drawer, .account-dialog, .fight-club-dialog, .media-edit-dialog';
const REMOTE_REPEAT_MS = 95;
const POSTER_REPEAT_MS = 65;

export function visibleControls(container) {
  return [...(container?.querySelectorAll(CONTROL) || [])].filter((element) =>
    !element.closest('[inert], [hidden]') && element.getClientRects().length > 0
    && getComputedStyle(element).visibility !== 'hidden');
}

export function focusControl(element) {
  element?.focus({ preventScroll: true });
  element?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function point(element) {
  const { x, y, width, height } = element.getBoundingClientRect();
  return { element, x: x + width / 2, y: y + height / 2, width, height };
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

export function useRemote({ root, modalOpen, layer, orderedLayer, onBack, onDirection, focus, restoreFocus, canRepeatWithinSet }) {
  const current = useRef(null);
  const lastMoveAt = useRef(-Infinity);
  const previousDialog = useRef(null);
  current.current = { modalOpen, layer, orderedLayer, onBack, onDirection, focus, restoreFocus, canRepeatWithinSet };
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
      const { modalOpen, layer, orderedLayer, onDirection, onBack, focus, restoreFocus, canRepeatWithinSet } = current.current;
      const active = document.activeElement;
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
      const controls = visibleControls(scope);
      if (!controls.includes(active)) {
        if (controls.length) focusControl(controls[0]);
        else if (!modalOpen) restoreFocus();
        return;
      }
      if (orderedLayer && !modalOpen && (direction === 'Up' || direction === 'Down')) {
        focusControl(controls[controls.indexOf(active) + (direction === 'Down' ? 1 : -1)]);
        return;
      }
      const section = direction === 'Down' && scope?.matches('.media-drawer') ? drawerDownTarget(active, controls) : null;
      const next = section || directionalTarget(point(active), controls.filter((node) => node !== active).map(point), direction);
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
