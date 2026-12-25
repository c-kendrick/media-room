import { cloneElement, memo, startTransition, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ChevronDown, ChevronLeft, ChevronRight, Clapperboard, LibraryBig, ListOrdered, Search, Shuffle, UserRound } from 'lucide-react';
import { createTvLibraryIndex } from './library-index.js';
import { sortLibraries } from '../library-system.js';
import { formatLoggedDate } from '../logged-date.js';
import { prefersReducedData } from '../poster-observer.js';
import { libraryPosterPages, railPosterPages, shelfPage } from './poster-order.js';
import { preloadShelfPosters, preloadUrl } from './preload-posters.js';
import { itemFocusId, moveShelfItem } from './navigation.js';
import { focusControl, useRemote, visibleControls } from './use-remote.js';
import { prepareShelfPoster, TvShelfPoster } from './TvShelfPoster.jsx';
import { TvSearch } from './TvSearch.jsx';
import { ChristmasHat } from '../ChristmasDecorations.jsx';
import './tv.css';

const shelfFocusId = (shelf) => `shelf:${shelf.shelf_id}`;
const DEFAULT_POSITION = { shelfId: null, shelves: {} };
const EMPTY_ITEMS = [];
// Leave rapid taps on the rail. Focus and explicit selections never wait.
const SHELF_PREVIEW_DELAY_MS = 120;
const SHELF_KEY_RELEASE_FALLBACK_MS = 1200;
const EMPTY_PAGES = [];
const RECENT_SETS = 2;
const ARTWORK_SWAP_TIMEOUT_MS = 200;

function setKey(scope, shelfId, page) {
  return JSON.stringify([scope, shelfId, page]);
}

function usesTwoRows(pages) {
  // The first set is full if there are enough items for two rows anywhere on the shelf.
  return Boolean(pages?.[0]?.[1]?.length);
}

function artworkImages(grid) {
  return [...(grid?.querySelectorAll('.tv-shelf-artwork') || [])];
}

function readPosition(key) {
  try { return JSON.parse(localStorage.getItem(key)) || DEFAULT_POSITION; }
  catch { return DEFAULT_POSITION; }
}

const PosterFace = memo(function PosterFace({ src, title, prepareArtwork, Poster, eager }) {
  const artwork = src && (prepareArtwork ? <TvShelfPoster key={src} src={src} />
    : <Poster key={src} src={src} alt="" eager={eager} />);
  return <>
    <span className="tv-cover">
      {artwork}
      {(!src || prepareArtwork) && <span className="tv-cover-fallback" aria-hidden="true">
        <Clapperboard aria-hidden="true" /><span>{title}</span>
      </span>}
    </span>
    <span className="tv-poster-label">{title}</span>
  </>;
});

// Only the old and new current shelf need new button props. Keep all
// other button elements stable across renders, even with a long rail.
const ShelfLinks = memo(function ShelfLinks({ shelves, current }) {
  const buttons = useMemo(() => shelves.map((entry, index) => (
    <button key={entry.shelf_id} className="tv-shelf-link" data-tv-focus={shelfFocusId(entry)} data-index={index}>
      {entry.ownerName && <small>{entry.ownerName}</small>}<span>{entry.name}</span>
    </button>
  )), [shelves]);
  if (!buttons.length) return null;
  const links = buttons.slice();
  links[current] = cloneElement(buttons[current], { 'aria-current': true });
  return links;
});

export default function TvRoom({
  data, accountScope, account, collections, collectionId, mainWatchlistId, clubs, selectedClubId, onSelectClub,
  loading, error, onRetry, onSelectCollection, onSelectLibrary, onPrepareCollection, onOpenItem, onOpenAccount,
  onRandom, modalOpen, notify, credits, getSearchText, getTags, getSection, getTitle, getPosterUrl, Poster, CardDetails,
  renderCollectionAvatar, accountAvatar, homeNavLabel, clubPageTitle, christmasDecorations,
}) {
  const root = useRef(null);
  const left = useRef(null);
  const content = useRef(null);
  const options = useRef(null);
  const lowerShelfArea = useRef(null);
  const activePosterGrid = useRef(null);
  const setControl = useRef(null);
  const pendingShelfPreview = useRef(null);
  const railPriority = useRef(null);
  const artworkRequest = useRef(null);
  const stagedPosterGrid = useRef(null);
  const stagedLowerShelfArea = useRef(null);
  const shelfScrollKeys = useRef(new Set());
  const searchOrigin = useRef('left:search');
  const lastLeft = useRef('left:search');
  const searchLoad = useRef(0);
  const pickRequest = useRef(false);
  const refreshOnResume = useRef(null);
  const focus = useRef('left:search');
  const latestPositions = useRef(new Map());
  const dirtyPositionKeys = useRef(new Set());
  const positionSaveTimer = useRef(null);
  const [search, setSearch] = useState(false);
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState('');
  const [panel, setPanel] = useState(null);
  const [filter, setFilter] = useState(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [picking, setPicking] = useState(false);
  const [positions, setPositions] = useState({});
  const [lowerShelfCapacity, setLowerShelfCapacity] = useState(0);
  const [firstRowFillsPreview, setFirstRowFillsPreview] = useState(false);
  const [stagedSet, setStagedSet] = useState(null);
  const [recentSets, setRecentSets] = useState([]);
  refreshOnResume.current = data.storage === 'supabase' && !loading && !modalOpen && !picking && !search ? onRetry : null;

  const library = data.selectedLibrary;
  const libraryType = library?.type || 'screen';
  const preloadArtwork = data.mainWatchlist || libraryType === 'screen';
  const key = `media-room:tv:${JSON.stringify([accountScope, data.collectionId, data.mainWatchlist ? selectedClubId : library?.id || 'screen'])}`;
  const stored = useMemo(() => readPosition(key), [key]);
  const position = positions[key] || stored;
  const selectLibrary = useMemo(() => createTvLibraryIndex(
    data.media, data.mediaShelves, data.mainWatchlist, getSection,
  ), [accountScope, data.collectionId, data.media, data.mediaShelves, data.mainWatchlist, getSection]);
  const { shelves, allItems, libraryItems, shelfItems, shelfPages } = selectLibrary(library);
  const shelfIndex = Math.max(0, shelves.findIndex((shelf) => shelf.shelf_id === position.shelfId));
  const shelf = shelves[shelfIndex];
  const items = shelfItems.get(shelf?.shelf_id) || EMPTY_ITEMS;
  const segments = shelfPages.get(shelf?.shelf_id) || EMPTY_PAGES;
  const activePage = shelfPage(segments, position.shelves?.[shelf?.shelf_id]?.page);
  const rows = segments[activePage] || [];
  const hasPosters = rows.some((row) => row.length);
  const currentSetKey = setKey(key, shelf?.shelf_id, activePage);
  const hasTwoRows = usesTwoRows(segments);
  const hasLowerShelves = !loading && !hasTwoRows && shelfIndex + 1 < shelves.length;
  const previewCount = preloadArtwork ? Math.max(1, lowerShelfCapacity) : lowerShelfCapacity;
  const libraries = useMemo(() => sortLibraries((data.libraries || []).filter((entry) => !entry.deleted_at)), [data.libraries]);
  const choices = data.mainWatchlist ? clubs : libraries;
  const selectedChoice = data.mainWatchlist ? selectedClubId : library?.id;

  function lowerPreviews(shelfId, count) {
    const index = shelves.findIndex((entry) => entry.shelf_id === shelfId);
    if (loading || index < 0 || usesTwoRows(shelfPages.get(shelfId))) return EMPTY_ITEMS;
    return shelves.slice(index + 1, index + 1 + count);
  }

  const adjacentPages = useMemo(() => [segments[activePage + 1], segments[activePage - 1]], [segments, activePage]);
  const preferredPosters = useEffectEvent((source) => {
    const id = focus.current;
    if (source !== shelfPages || search) return;
    const rail = railPriority.current;
    if (id === rail?.id) return rail.ahead && shelfScrollKeys.current.size ? rail.ahead : rail.pages;
    if (id === 'pick' || id === 'sets' || id.startsWith('item:')) return adjacentPages;
  });

  // Keep bounded URL hints in this TV session. Never retain images
  // or reuse hints across accounts, collections or poster resolvers.
  const warmed = useMemo(() => new Map(), [accountScope, data.collectionId, getPosterUrl]);
  const preloadLibrary = useEffectEvent(() => {
    const pages = libraryPosterPages(shelves, shelfPages, shelfIndex, activePage, position.shelves);
    return preloadShelfPosters(pages, getPosterUrl, () => preferredPosters(shelfPages), warmed);
  });

  useEffect(() => {
    if (preloadArtwork && !loading) return preloadLibrary();
  }, [key, loading, preloadArtwork, shelves, shelfPages, getPosterUrl]);

  const cancelShelfPreview = useCallback(() => {
    const pending = pendingShelfPreview.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    if (pending.frame != null) window.cancelAnimationFrame(pending.frame);
    if (pending.preparing) startTransition(() => setStagedSet(null));
    pendingShelfPreview.current = null;
  }, []);

  useLayoutEffect(() => {
    const pending = pendingShelfPreview.current;
    if (pending && (pending.key !== key || search || panel || modalOpen
      || !shelves.some((entry) => entry.shelf_id === pending.shelfId))) {
      shelfScrollKeys.current.clear();
      cancelShelfPreview();
    }
  }, [key, search, panel, modalOpen, shelves, cancelShelfPreview]);

  const cancelArtworkSwap = useCallback(() => {
    if (!artworkRequest.current) return;
    artworkRequest.current = null;
    setStagedSet(null);
  }, []);

  useLayoutEffect(() => {
    return () => {
      railPriority.current = null;
      cancelArtworkSwap();
    };
  }, [key, search, panel, modalOpen, loading, shelfPages, cancelArtworkSwap]);

  useLayoutEffect(() => {
    // Start a new two-row grid at the last known cover size. Still measure
    // its actual metadata, header and viewport before displaying the result.
    const grid = stagedPosterGrid.current;
    if (grid?.dataset.rows === '2') {
      const previous = activePosterGrid.current?.querySelector('.tv-cover')?.style.getPropertyValue('--tv-cover-height');
      if (previous) {
        for (const cover of grid.querySelectorAll('.tv-cover')) cover.style.setProperty('--tv-cover-height', previous);
      }
    }
    if (!stagedSet?.commit) return;
    const images = [...artworkImages(stagedPosterGrid.current), ...artworkImages(stagedLowerShelfArea.current)];
    // Commit after the current layout effects restore focus to the outgoing set.
    const timer = window.setTimeout(stagedSet.commit, ARTWORK_SWAP_TIMEOUT_MS);
    void Promise.all(images.map(prepareShelfPoster)).then(stagedSet.commit);
    return () => window.clearTimeout(timer);
  }, [stagedSet]);

  function showShelfSet(shelfId, page, apply, cursor) {
    const id = setKey(key, shelfId, page);
    function commitPosition() {
      if (preloadArtwork && (hasPosters || hasLowerShelves) && id !== currentSetKey) {
        const previous = { scope: key, id: currentSetKey, shelfId: shelf.shelf_id, page: activePage };
        setRecentSets((recent) => [
          previous, ...recent.filter((entry) => entry.scope === key && entry.id !== id && entry.id !== previous.id),
        ].slice(0, RECENT_SETS));
      }
      apply();
    }

    // Left can enter a rail preview while it is decoding. Keep the original
    // deadline and images, but honor the latest focus destination.
    if (artworkRequest.current?.id === id) {
      artworkRequest.current.commitPosition = commitPosition;
      artworkRequest.current.cursor = cursor;
      return;
    }
    cancelArtworkSwap();

    const hasActiveArtwork = shelfPages.get(shelfId)?.[page]?.some((row) => row.some((item) => item.poster_url));
    const hasPreviews = lowerPreviews(shelfId, 1).length > 0;
    if (!preloadArtwork || loading || id === currentSetKey || (!hasActiveArtwork && !hasPreviews)) {
      commitPosition();
      return;
    }

    const selectorId = CSS.escape(id);
    const retainedGrid = root.current?.querySelector(`[data-tv-set="${selectorId}"]`);
    const retainedPreviews = root.current?.querySelector(`[data-tv-lower-set="${selectorId}"]`);
    const retainedImages = [...artworkImages(retainedGrid), ...artworkImages(retainedPreviews)];
    if ((!hasActiveArtwork || retainedGrid) && (!hasPreviews || retainedPreviews)
      && retainedImages.every((image) => image.dataset.tvArtwork)) {
      commitPosition();
      return;
    }

    const request = {
      id, commitPosition, cursor,
      commit() {
        if (artworkRequest.current !== request) return;
        // Close the gap between clearing a directional request and publishing
        // its new grid. A key arriving in that gap would see the outgoing page.
        const finish = () => {
          cancelArtworkSwap();
          request.commitPosition();
        };
        if (request.cursor) flushSync(finish);
        else finish();
      },
    };
    artworkRequest.current = request;
    setStagedSet({ scope: key, id, shelfId, page, commit: request.commit });
  }

  useLayoutEffect(() => {
    if (search || !hasTwoRows) return;
    const grid = activePosterGrid.current;
    const control = setControl.current;
    const body = grid.parentElement;
    const measure = () => {
      // Reserve each row's tallest combination of labels, reactions and metadata.
      const [firstRowDetails, secondRowDetails = firstRowDetails] = [...grid.children].map((row) => Math.max(
        ...[...row.children].map((card) => card.getBoundingClientRect().height - card.querySelector('.tv-cover').getBoundingClientRect().height),
      ));
      const detailsHeight = firstRowDetails + secondRowDetails;
      const rowGap = parseFloat(getComputedStyle(grid).rowGap);
      const controlHeight = control.offsetHeight + parseFloat(getComputedStyle(control).marginTop);
      const coverHeight = Math.max(0, Math.floor((body.clientHeight - controlHeight - rowGap - detailsHeight) / 2));
      // Keep the size change local. A grid-level variable is inherited
      // by every label, rating and reaction under the grid.
      for (const cover of grid.querySelectorAll('.tv-cover')) {
        cover.style.setProperty('--tv-cover-height', `${coverHeight}px`);
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [body, grid, control]) observer.observe(element);
    return () => observer.disconnect();
  }, [hasTwoRows, rows, search]);

  useLayoutEffect(() => {
    if (search || !hasLowerShelves) return;
    const region = lowerShelfArea.current;
    if (!region) return;
    const measure = () => {
      const fontSize = Number.parseFloat(getComputedStyle(region).fontSize);
      setLowerShelfCapacity(Math.floor(region.clientHeight / (4 * fontSize)));
      // The heading budget can fit several empty shelves. A single populated
      // row often extends past the clip edge, even before any further rows.
      const row = region.firstElementChild?.querySelector('.tv-poster-row');
      setFirstRowFillsPreview(Boolean(row && row.getBoundingClientRect().bottom >= region.getBoundingClientRect().bottom));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(region);
    if (region.firstElementChild) observer.observe(region.firstElementChild);
    return () => observer.disconnect();
  }, [currentSetKey, hasLowerShelves, lowerShelfCapacity, search, shelfPages]);

  function moveFocus(id, afterRender = false) {
    cancelArtworkSwap();
    focus.current = id;
    if (afterRender) return;
    // The active grid is sized to the viewport. Its buttons never need to scroll a rail.
    if (id.startsWith('item:')) {
      const button = activePosterGrid.current?.querySelector(`[data-tv-focus="${CSS.escape(id)}"]`);
      if (button) {
        button.focus({ preventScroll: true });
        if (document.activeElement === button) return;
      }
    }
    restoreFocus();
  }

  function findFocus(id) {
    const node = root.current?.querySelector(`[data-tv-focus="${CSS.escape(id)}"]`);
    if (node && !node.disabled && !node.closest('[inert], [hidden]') && node.getClientRects().length > 0) return node;
  }

  function restoreFocus() {
    const fallback = panel ? 'panel:back' : search ? 'search:input' : focus.current.startsWith('left:') ? 'left:search' : 'pick';
    const node = findFocus(focus.current) || findFocus(fallback) || findFocus('left:search');
    if (!node) return;
    if (document.activeElement !== node) focusControl(node);
    else focus.current = node.dataset.tvFocus;
  }

  const flushPositions = useCallback(() => {
    window.clearTimeout(positionSaveTimer.current);
    positionSaveTimer.current = null;
    for (const dirtyKey of dirtyPositionKeys.current) {
      try { localStorage.setItem(dirtyKey, JSON.stringify(latestPositions.current.get(dirtyKey))); }
      catch { /* Keep this session’s position in memory. */ }
    }
    dirtyPositionKeys.current.clear();
  }, []);

  function rememberedShelf(entry = shelf) {
    return (latestPositions.current.get(key) || position).shelves?.[entry?.shelf_id];
  }

  function updatePosition(shelfId, update) {
    if (!shelfId) return;
    const latest = latestPositions.current.get(key);
    const previous = latest || position;
    const existing = previous.shelves?.[shelfId];
    if (shelfId === previous.shelfId && Object.entries(update).every(([name, value]) => existing?.[name] === value)) return;
    // The session copy is private to event handlers and storage. Never
    // publish its mutable dictionary to React or copy it on each arrow.
    const memory = latest?.shelves ?? { ...previous.shelves };
    const entry = { ...existing, ...update };
    // Define an own property even for an imported ID such as "__proto__".
    Object.defineProperty(memory, shelfId, { value: entry, enumerable: true, configurable: true, writable: true });
    latestPositions.current.set(key, { shelfId, shelves: memory });
    dirtyPositionKeys.current.add(key);
    if (positionSaveTimer.current === null) positionSaveTimer.current = window.setTimeout(flushPositions, 250);
    // Only a set change needs a new page lookup for rendering and preload.
    const pageChanged = update.page !== undefined && update.page !== (existing?.page ?? 0);
    if (shelfId === previous.shelfId && !pageChanged) return;

    const publish = () => setPositions((current) => {
      const pages = (current[key] || position).shelves;
      const next = { shelfId, shelves: pageChanged ? { ...pages, [shelfId]: entry } : pages };
      return { ...current, [key]: next };
    });
    // First focus pins the default shelf across future reorders. The same
    // page is already visible, so this bookkeeping can yield to the remote.
    if (!previous.shelfId && shelfId === shelf?.shelf_id && !pageChanged) startTransition(publish);
    else publish();
  }

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'hidden') flushPositions();
      else void refreshOnResume.current?.().catch(() => {});
    };
    window.addEventListener('pagehide', flushPositions);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('pagehide', flushPositions);
      cancelShelfPreview();
      flushPositions();
    };
  }, [cancelShelfPreview, flushPositions]);

  useEffect(() => {
    if (shelf && !focus.current.startsWith('shelf:')) findFocus(shelfFocusId(shelf))?.scrollIntoView({ block: 'nearest' });
  }, [shelf?.shelf_id, search]);

  function changeShelf(index, target) {
    const next = shelves[index];
    if (!next) return;
    cancelShelfPreview();
    const page = shelfPage(shelfPages.get(next.shelf_id), position.shelves?.[next.shelf_id]?.page);
    if (target !== 'rail') return updatePage(page, target, index);
    railPriority.current = null;
    moveFocus(shelfFocusId(next));
    showShelfSet(next.shelf_id, page, () => updatePosition(next.shelf_id, {}));
  }

  function previewShelf(origin, step) {
    const index = origin + step;
    const next = shelves[index];
    if (!next) return;
    const rapid = Boolean(pendingShelfPreview.current || artworkRequest.current);
    cancelShelfPreview();
    const id = shelfFocusId(next);
    moveFocus(id);
    if (preloadArtwork) {
      const pages = railPosterPages(shelves, shelfPages, index, step, position.shelves);
      // A held direction is likely to advance again before a new transfer
      // can finish. Once released, the actual landing set takes priority.
      const ahead = shelfScrollKeys.current.size ? [pages[1], pages[0], pages[2], pages[3]] : null;
      railPriority.current = { id, pages, ahead };
    }
    if (next === shelf) return;

    pendingShelfPreview.current = { shelfId: next.shelf_id, key, rapid, timer: null };
  }

  function scheduleShelfPreview(delay) {
    const pending = pendingShelfPreview.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pending.timer = window.setTimeout(() => {
      pendingShelfPreview.current = null;
      if (pending.preparing) setStagedSet(null);
      shelfScrollKeys.current.clear();
      const page = shelfPage(shelfPages.get(pending.shelfId) || EMPTY_PAGES, position.shelves?.[pending.shelfId]?.page);
      showShelfSet(pending.shelfId, page, () => updatePosition(pending.shelfId, {}));
    }, delay);
  }

  function handleShelfScrollKeyDown({ key: arrow }) {
    if (arrow !== 'ArrowUp' && arrow !== 'ArrowDown') return;
    shelfScrollKeys.current.add(arrow);
    // Even throttled repeats keep the preview pending. Recover if a remote drops keyup.
    scheduleShelfPreview(SHELF_KEY_RELEASE_FALLBACK_MS);
  }

  function prepareRailPreview(pending) {
    if (pendingShelfPreview.current !== pending || shelfScrollKeys.current.size
      || document.hidden || prefersReducedData()) return;
    const { shelfId } = pending;
    const pages = shelfPages.get(shelfId);
    if (!pages?.length) return;
    const page = shelfPage(pages, position.shelves?.[shelfId]?.page);
    const id = setKey(key, shelfId, page);
    if (recentSets.some((entry) => entry.id === id)) return;
    // Preparation is speculative. Include lower previews in the same
    // artwork trust check as the background queue.
    const canPrepare = (rows) => !rows || rows.every((row) =>
      row.every((item) => !item.poster_url || preloadUrl(item, getPosterUrl)));
    if (!canPrepare(pages[page])) return;
    for (const { shelf_id: nextId } of lowerPreviews(shelfId, previewCount)) {
      const sets = shelfPages.get(nextId);
      if (!canPrepare(sets[shelfPage(sets, position.shelves?.[nextId]?.page)])) return;
    }
    pending.preparing = true;
    startTransition(() => setStagedSet({ scope: key, id, shelfId, page, source: shelfPages, previewCount }));
  }

  function handleShelfScrollKeyUp({ key: arrow }) {
    if (shelfScrollKeys.current.delete(arrow) && !shelfScrollKeys.current.size) {
      scheduleShelfPreview(SHELF_PREVIEW_DELAY_MS);
      // Use the existing pause to decode one likely destination. Give the
      // focus highlight the first frame and avoid mounting every passing grid.
      const pending = pendingShelfPreview.current;
      if (pending && !pending.rapid && preloadArtwork && !loading) {
        pending.frame = window.requestAnimationFrame(() => prepareRailPreview(pending));
      }
    }
  }

  // Keep the destination of accepted presses while the outgoing grid still
  // owns DOM focus. A reversal can cancel the swap without replaying events.
  function pendingCursor(id) {
    const cursor = artworkRequest.current?.cursor;
    return cursor?.origin === id ? cursor : null;
  }

  // An accepted move can be ahead of the DOM while posters decode. Enter
  // belongs to that destination, never to the outgoing button. Publish the
  // grid now and activate only if focus actually reached the intended control.
  function confirmPending(active) {
    const request = artworkRequest.current;
    const cursor = request?.cursor;
    if (!cursor || active?.dataset.tvFocus !== cursor.origin) return false;
    request.commit();
    const target = document.activeElement;
    if (target?.dataset.tvFocus === cursor.target && root.current?.contains(target)) target.click();
    return true;
  }

  function updatePage(page, target, index = shelfIndex) {
    if (index === shelfIndex && page === activePage) {
      moveFocus(target);
      return;
    }
    const origin = focus.current;
    const shelfId = shelves[index].shelf_id;
    const cursor = pendingCursor(origin);
    const lastItem = cursor?.index === index ? cursor.item : undefined;
    const item = target.startsWith('item:') ? target : lastItem;
    const rail = target.startsWith('shelf:');
    // Leaving the grid for its rail must not undo a page turn still decoding.
    if (rail) focusControl(findFocus(target));
    showShelfSet(shelfId, page, () => {
      updatePosition(shelfId, { page, focus: rail ? cursor?.target || 'pick' : target, ...(item && { item }) });
      if (!rail) moveFocus(target, true);
    }, { origin: rail ? target : origin, index, page, target, item });
  }

  function focusShelf() {
    moveFocus(rememberedShelf()?.focus || 'pick');
  }

  function onDirection(direction, id) {
    const cursor = pendingCursor(id);
    if (cursor) id = cursor.target;
    if (id.startsWith('left:')) {
      if (direction === 'Right') focusShelf();
      if (direction === 'Up' || direction === 'Down') {
        const controls = visibleControls(left.current);
        const index = controls.findIndex((node) => node.dataset.tvFocus === id);
        const next = controls[index + (direction === 'Down' ? 1 : -1)];
        if (next) moveFocus(next.dataset.tvFocus);
      }
      return true;
    }
    if (id.startsWith('shelf:')) {
      const index = shelves.findIndex((entry) => shelfFocusId(entry) === id);
      if (index < 0) moveFocus('pick');
      else if (direction === 'Left' && cursor) updatePage(cursor.page, 'pick', index);
      else if (direction === 'Left') changeShelf(index, 'pick');
      else if (direction === 'Up' || direction === 'Down') previewShelf(index, direction === 'Down' ? 1 : -1);
      return true;
    }
    const index = cursor?.index ?? shelfIndex;
    const page = cursor?.page ?? activePage;
    const pages = index === shelfIndex ? segments : shelfPages.get(shelves[index].shelf_id);
    const enterRail = () => {
      if (shelves[index]) updatePage(page, shelfFocusId(shelves[index]), index);
    };
    if (id === 'pick' || id === 'sets' || id === 'retry') {
      const top = id === 'pick' || id === 'retry';
      if (direction === 'Left' || direction === 'Right') {
        if (id === 'sets') {
          const next = page + (direction === 'Left' ? -1 : 1);
          if (pages[next]) updatePage(next, 'sets', index);
        } else if (direction === 'Left') moveFocus(lastLeft.current);
        else enterRail();
      } else if (id === 'retry') {
        moveFocus(direction === 'Up' ? 'pick' : 'sets');
      } else if (direction === (top ? 'Up' : 'Down')) {
        changeShelf(index + (top ? -1 : 1), top ? 'pick' : 'sets');
      } else {
        const pageRows = pages[page] || [];
        const row = top ? pageRows[0] : pageRows.filter((entry) => entry.length).at(-1);
        const lastItem = cursor?.item || rememberedShelf(shelves[index])?.item;
        const last = row?.find((item) => itemFocusId(item) === lastItem);
        const target = last || row?.[Math.floor((row.length - 1) / 2)];
        updatePage(page, target ? itemFocusId(target) : findFocus('retry') ? 'retry' : top ? 'sets' : 'pick', index);
      }
      return true;
    }
    const move = moveShelfItem(pages, page, id, direction);
    if (!move) return false;
    if (move.focus) updatePage(move.page, move.focus, index);
    else if (move.edge === 'Left') moveFocus(lastLeft.current);
    else enterRail();
    return true;
  }

  function closeSearch() {
    searchLoad.current += 1;
    setSearch(false);
    setEditing(false);
    setSearchLoading(false);
    moveFocus(searchOrigin.current, true);
  }

  function onBack() {
    if (filter) {
      setFilter(null);
      moveFocus(`panel:group:${filter}`, true);
    } else if (panel) {
      setPanel(null);
      moveFocus(panel === 'library' ? 'left:library' : 'search:advanced', true);
    } else if (editing) {
      setEditing(false);
      moveFocus('search:advanced');
    } else if (search) closeSearch();
    else {
      const pending = cancelShelfPreview(true);
      if (pending) updatePosition(pending, {});
      moveFocus(lastLeft.current);
    }
  }

  function canRepeatWithinSet(direction, id) {
    const cursor = pendingCursor(id);
    const target = cursor?.target ?? id;
    const page = cursor?.page ?? activePage;
    if (!target.startsWith('item:')) return false;
    const pages = cursor ? shelfPages.get(shelves[cursor.index].shelf_id) : segments;
    const move = moveShelfItem(pages, page, target, direction);
    return move?.page === page && Boolean(move.focus?.startsWith('item:'));
  }

  useRemote({ root, modalOpen, layer: panel ? options : search ? content : null, orderedLayer: Boolean(panel), onBack, onDirection, focus, restoreFocus, canRepeatWithinSet, confirmPending });

  function rememberFocus(event) {
    const id = event.target.dataset.tvFocus;
    if (!id) return;
    focus.current = id;
    if (!id.startsWith('shelf:')) {
      railPriority.current = null;
      shelfScrollKeys.current.clear();
      cancelShelfPreview();
    }
    if (id.startsWith('left:')) lastLeft.current = id;
    if (id.startsWith('item:')) updatePosition(shelf?.shelf_id, { page: activePage, focus: id, item: id });
    else if (id === 'pick' || id === 'sets') updatePosition(shelf?.shelf_id, { page: activePage, focus: id });
  }

  function openSearch() {
    searchOrigin.current = focus.current;
    setSearch(true);
    setQuery('');
    setSearchLoading(true);
    moveFocus('search:input', true);
    const request = ++searchLoad.current;
    void onPrepareCollection({ details: true }).catch(() => {
      if (searchLoad.current === request) notify('Some collection search details could not be loaded.');
    }).finally(() => {
      if (searchLoad.current === request) setSearchLoading(false);
    });
  }

  function openLibraryPicker() {
    if (!choices.length) return;
    setPanel('library');
    moveFocus(selectedChoice ? `panel:library:${selectedChoice}` : 'panel:back', true);
  }

  async function libraryPick() {
    if (pickRequest.current || loading || !libraryItems.length) return;
    pickRequest.current = true;
    setPicking(true);
    try {
      const candidates = new Map(libraryItems.map((item) => [item.database_id || item.item_id, item]));
      await onRandom([...candidates.values()]);
    } catch { notify('The library could not be prepared for Pick.'); }
    finally { pickRequest.current = false; setPicking(false); }
  }

  const renderPoster = useCallback(function renderPoster(item, id, onOpen, meta = {}) {
    const title = getTitle(item.title);
    const src = item.poster_url && getPosterUrl(item.poster_url);
    const face = <PosterFace src={src} title={title} prepareArtwork={meta.prepareArtwork}
      Poster={Poster} eager={Boolean(onOpen) && !id.startsWith('result:')} />;
    return <article key={meta.slot ?? id} className="tv-poster-card">
      {onOpen ? <button className="tv-poster-open" type="button" data-tv-focus={meta.hidden ? undefined : id} onClick={onOpen}>{face}</button>
        : <div className="tv-poster-open">{face}</div>}
      <CardDetails item={item} title={title} loggedDate={meta.date} seasonal={meta.seasonal} watchlisted={meta.watchlisted} audience={meta.audience} currentUserId={account?.profile?.id} readOnly />
      {meta.rank && <small className="tv-rank" aria-label={`Shelf position ${meta.rank}`}>#{meta.rank}</small>}
    </article>;
  }, [getTitle, getPosterUrl, Poster, CardDetails, account?.profile?.id]);

  function renderShelfRows(entry, segment, page, active, hidden = false) {
    return segment.map((row, rowIndex) => row.length > 0 && <div className="tv-poster-row" key={rowIndex}>
      {row.map((item, column) => renderPoster(item, itemFocusId(item), active ? () => onOpenItem(item.item_id, entry.shelf_id) : null, {
        slot: active ? column : undefined,
        prepareArtwork: preloadArtwork,
        hidden,
        seasonal: entry.seasonal,
        watchlisted: entry.seasonal && item.seasonalWatchlisted,
        audience: entry.shelf_id === 'seasonal-animation' ? item.animationAudience : null,
        rank: entry.numbered ? page * 14 + rowIndex * 7 + column + 1 : null,
        date: entry.datedItems ? formatLoggedDate(item.logged_on) : '',
      }))}
    </div>);
  }

  const mountedSets = new Map();
  if (shelf) mountedSets.set(currentSetKey, { id: currentSetKey, shelfId: shelf.shelf_id, page: activePage });
  for (const entry of [stagedSet, ...recentSets]) {
    // Never speculate on a different snapshot or an unvalidated lower row.
    if (entry?.source && (entry.source !== shelfPages || entry.previewCount !== previewCount)) continue;
    if (entry?.scope === key && !mountedSets.has(entry.id)) mountedSets.set(entry.id, entry);
  }

  const showCollections = data.storage === 'supabase' && !data.shared;
  return <div ref={root} className="tv-room" onFocusCapture={rememberFocus}>
    <div className="tv-browse" inert={search || Boolean(panel) || modalOpen} hidden={search}>
      <aside className="tv-left" aria-label="Collection navigation">
        <div className="brand tv-brand"><span className="brand-mark">KM{christmasDecorations && <ChristmasHat />}</span><span><strong>Kit’s Media<br />Room</strong></span></div>
        <nav ref={left} aria-label="Collections and library" className="tv-left-nav">
          <button className="tv-rail-button tv-search-trigger" data-tv-focus="left:search" onClick={openSearch}><Search />Search</button>
          <button className="tv-rail-button" data-tv-focus="left:pick" aria-disabled={loading || picking || !libraryItems.length} onClick={libraryPick}><Shuffle />{picking ? 'Picking…' : 'Pick from library'}</button>
          <button className="tv-rail-button tv-library" data-tv-focus="left:library" aria-haspopup={choices.length ? 'dialog' : undefined} aria-disabled={!choices.length}
            onClick={openLibraryPicker}>
            <LibraryBig /><span>{data.mainWatchlist ? clubPageTitle || clubs.find((club) => club.id === selectedClubId)?.name || homeNavLabel : library?.name || 'Film & TV'}</span><ChevronDown />
          </button>
          {showCollections && <div className="tv-collections">
            <small className="tv-nav-label">Collections</small>
            <button className="tv-rail-button" data-tv-focus={`left:collection:${mainWatchlistId}`} aria-current={collectionId === mainWatchlistId || undefined} onClick={() => onSelectCollection(mainWatchlistId)}><ListOrdered />{homeNavLabel}</button>
            {collections.map((collection) => <button key={collection.id} className="tv-rail-button" data-tv-focus={`left:collection:${collection.id}`} aria-current={collection.id === collectionId || undefined}
              onClick={() => onSelectCollection(collection.id)}>{renderCollectionAvatar(collection)}{collection.title}</button>)}
          </div>}
          <button className="tv-rail-button tv-account" data-tv-focus="left:account" onClick={onOpenAccount}>{accountAvatar || <UserRound />}{account?.profile?.display_name || 'Sign in'}</button>
        </nav>
      </aside>
      <main className="tv-centre" aria-busy={loading}>
        <section className="tv-active-shelf" aria-labelledby="tv-shelf-title">
          <header className={'tv-shelf-header' + (shelf?.shelf_id === 'seasonal-christmas' ? ' christmas-shelf' : '') + (shelf?.motif ? ' featured-shelf' : '')}
            style={shelf?.motif ? { '--shelf-accent': shelf.colour } : undefined}>
            <div className="tv-shelf-heading">
              {!data.mainWatchlist && shelf?.ownerName && <span className="tv-nav-label">{shelf.ownerName}</span>}
              <h1 id="tv-shelf-title">{shelf?.motif && <span className="featured-shelf-motif" aria-hidden="true">{shelf.motif}</span>}{shelf?.name || library?.name || data.collectionTitle}</h1>
              {!data.mainWatchlist && shelf?.subtitle && <p>{shelf.subtitle}</p>}
            </div>
            <button className="tv-quiet tv-shelf-pick" data-tv-focus="pick" aria-label={shelf ? `Pick randomly from ${shelf.name}` : 'Pick from shelf'}
              aria-disabled={!items.length || loading} onClick={() => { if (items.length && !loading) void onRandom(items, shelf.shelf_id); }}><Shuffle />Pick</button>
            {data.mainWatchlist && (shelf?.ownerName || shelf?.subtitle) && <div className="tv-shelf-context">
              {shelf.ownerName && <span className="tv-nav-label">{shelf.ownerName}</span>}
              {shelf.subtitle && <span className="tv-shelf-context-note">{shelf.subtitle}</span>}
            </div>}
          </header>
          <div className="tv-shelf-body" data-empty={!hasPosters || undefined} data-has-lower={hasLowerShelves || undefined} data-two-rows={hasTwoRows || undefined}>
            {[...mountedSets.values()].map((entry) => {
              const visible = entry.id === currentSetKey;
              const setShelf = visible ? shelf : shelves.find(({ shelf_id }) => shelf_id === entry.shelfId);
              const setRows = visible ? rows : shelfPages.get(entry.shelfId)?.[entry.page];
              if (!setShelf || !setRows?.some((row) => row.length)) return null;
              return <div key={entry.id} className="tv-poster-grid" hidden={!visible}
                ref={visible ? activePosterGrid : entry.id === stagedSet?.id ? stagedPosterGrid : null}
                data-tv-set={entry.id} data-rows={usesTwoRows(shelfPages.get(entry.shelfId)) ? 2 : 1}>
                {visible ? renderShelfRows(shelf, rows, activePage, true) : renderShelfRows(setShelf, setRows, entry.page, true, true)}
              </div>;
            })}
            {!hasPosters && <div className="tv-empty" role="status">
              <Clapperboard aria-hidden="true" />
              <p>{loading ? 'Opening the library…' : error ? 'This library could not be opened.' : shelf ? 'No items on this shelf yet.' : 'No shelves in this library yet.'}</p>
              {!loading && error && <button className="tv-quiet" data-tv-focus="retry" onClick={() => void onRetry().catch(() => notify('The library could not be refreshed.'))}>Try again</button>}
            </div>}
            <button className="tv-set-control" ref={setControl} data-tv-focus="sets" type="button" aria-label={segments.length ? `Set ${activePage + 1} of ${segments.length}. Use Left or Right to change sets.` : 'No sets'}
              onClick={() => { if (segments[activePage + 1]) updatePage(activePage + 1, 'sets'); }}>
              <ChevronLeft className={activePage === 0 ? 'tv-unavailable' : undefined} aria-hidden="true" />
              <span>{segments.length ? `Set ${activePage + 1} of ${segments.length}` : 'No sets'}</span>
              <ChevronRight className={activePage + 1 >= segments.length ? 'tv-unavailable' : undefined} aria-hidden="true" />
            </button>
            {[...mountedSets.values()].map((entry) => {
              const previews = lowerPreviews(entry.shelfId, Math.max(1, previewCount));
              if (!previews.length) return null;
              const visible = entry.id === currentSetKey;
              // An empty destination or preview can expose more of the next
              // shelves. Stage those too, so they arrive with artwork ready.
              const populated = shelfPages.get(entry.shelfId)?.length && shelfPages.get(previews[0].shelf_id)?.length;
              const count = firstRowFillsPreview && populated ? Math.min(1, previewCount) : previewCount;
              return <div key={entry.id} className="tv-lower-shelves" hidden={!visible} data-tv-lower-set={entry.id}
                ref={visible ? lowerShelfArea : entry.id === stagedSet?.id ? stagedLowerShelfArea : null}
                role="region" aria-label="Lower shelves">
                {previews.slice(0, count).map((preview, index) => {
                  const pages = shelfPages.get(preview.shelf_id);
                  const page = shelfPage(pages, position.shelves?.[preview.shelf_id]?.page);
                  return <section className={'tv-lower-shelf' + (preview.shelf_id === 'seasonal-christmas' ? ' christmas-shelf' : '') + (preview.motif ? ' featured-shelf' : '')}
                    style={preview.motif ? { '--shelf-accent': preview.colour } : undefined} key={preview.shelf_id} hidden={visible && index >= lowerShelfCapacity}>
                    {preview.ownerName && <span className="tv-nav-label">{preview.ownerName}</span>}
                    <h2>{preview.motif && <span className="featured-shelf-motif" aria-hidden="true">{preview.motif}</span>}{preview.name}</h2>
                    {pages[page] && <div className="tv-poster-grid">{renderShelfRows(preview, pages[page], page, false)}</div>}
                  </section>;
                })}
              </div>;
            })}
          </div>
        </section>
      </main>
      <aside className="tv-right" aria-label="Shelf navigation">
        <h2 className="tv-nav-label">Shelves</h2>
        <nav aria-label="Shelves" onKeyDown={handleShelfScrollKeyDown} onKeyUp={handleShelfScrollKeyUp}
          onClick={(event) => {
            const button = event.target.closest('.tv-shelf-link');
            if (button) changeShelf(Number(button.dataset.index), 'rail');
          }}>
          <ShelfLinks shelves={shelves} current={shelfIndex} />
        </nav>
      </aside>
    </div>
    {search && <TvSearch data={data} items={allItems} query={query} setQuery={setQuery} editing={editing} setEditing={setEditing}
      loading={searchLoading} onClose={closeSearch} onAdvanced={() => { setPanel('advanced'); moveFocus('panel:back', true); }} onFocusId={moveFocus}
      onOpen={onOpenItem} getSearchText={getSearchText} getTags={getTags} renderPoster={renderPoster}
      content={content} options={options} advanced={panel === 'advanced'} modalOpen={modalOpen} filter={filter} onBack={onBack}
      onSelect={(key) => { setFilter(key); moveFocus('panel:option:0', true); }} />}
    {panel === 'library' && <div className="tv-panel-layer" ref={options}>
      <section className="tv-panel" aria-labelledby="tv-library-title">
        <header><h2 id="tv-library-title">{data.mainWatchlist ? 'Clubs' : 'Libraries'}</h2>
          <button className="tv-quiet" data-tv-focus="panel:back" onClick={onBack}><ChevronLeft />Back</button></header>
        <div className="tv-option-list" data-tv-scroll>{choices.map((choice) => <button className="tv-option" data-tv-focus={`panel:library:${choice.id}`} key={choice.id}
          aria-current={choice.id === selectedChoice || undefined}
          onClick={() => {
            onBack();
            if (data.mainWatchlist) onSelectClub(choice.id);
            else void onSelectLibrary(choice.id).catch(() => notify('That library could not be loaded.'));
          }}>{choice.name}</button>)}</div>
      </section>
    </div>}
    {!search && <div className="tv-credits">{credits}</div>}
  </div>;
}
