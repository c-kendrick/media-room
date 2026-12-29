import { lazy, memo, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, preload } from 'react-dom';
import {
  Bell,
  BookOpen,
  Layers,
  Check,
  Copy,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clapperboard,
  Film,
  Eye,
  EyeOff,
  Download,
  Gamepad2,
  GripVertical,
  Heart,
  ListOrdered,
  Link2,
  LogIn,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RotateCw,
  Redo2,
  Search,
  Share2,
  Shuffle,
  SlidersHorizontal,
  Star,
  Stamp,
  Trash2,
  Upload,
  Undo2,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import { loadMediaSnapshot } from './data.js';
import { appSiteUrl, consumeRecoverySessionFromUrl, loadAuthenticatedAccount, registerWithPassword, requestPasswordRecovery, signInWithPassword, signOut, signupRateLimitDetails, updateDisplayName, updatePassword } from './auth.js';
import { loadCollectionLibraries, loadCollectionsLibraries, loadCompatibleShelves, loadLibraryDeletionImpact, loadMediaDetails, loadPublicCollections, loadSectionDetails, loadViewerScreenRatings, mergeSectionSnapshot } from './supabase-data.js';
import { addMediaOnShelves, bulkImportMedia, chooseDetailCandidate, choosePosterCandidate, copyShelfToLibrary, createCollaborativeShelfItem, createLibrary, createMediaOnShelves, createShelf, deleteShelf, enrichSectionDetails, enrichSectionPosters, getMediaItemVersionContext, importCollectionBackup, importMediaToShelves, inspectImportSource, moveMediaToShelf, moveShelfToLibrary, permanentlyDeleteLibrary, permanentlyDeleteMedia, replaceMediaShelfMemberships, reorderCollectionLibraries, reorderCollections, reorderLibraryShelves, reorderMainWatchlist, reorderShelfMedia, saveMediaItemDetails, searchDetailCandidates, searchDraftEnrichment, searchPosterCandidates, setMediaDeleted, setMediaStarRating, updateCanonicalTitleDefaults, updateLibrary, updateMediaItem, updateShelf } from './media-write.js';
import { applyPropagatedMediaUpdate, buildCanonicalDefaultsPayload, buildImportForm, buildImportOverrides, collectInvalidatedLibraryIds, DESCRIPTIVE_FIELD_LABELS, detailChangesFromFormPayload, formatFieldValueForInput, mediaFormPayload, splitMediaChanges } from './canonical-titles.js';
import { enrichmentCooldownRemaining, formatEnrichmentCooldown } from './enrichment-cooldown.js';
import { approveProfile, createClub, deactivateProfile, deleteClub, listClubs, listProfiles, rejectProfile, renameClub, restoreProfile, setUserClubs } from './admin.js';
import { applyMatchingStarRating, normalizeStarRating, STAR_RATING_STEPS } from './star-rating.js';
import { applyShelfMemberships, shelfInsertionPosition } from './shelf-membership.js';
import { SECTION_NOTE_DEFAULTS } from './section-notes.js';
import { OWNERSHIP_FILTER_OPTIONS } from './ownership-filter.js';
import { BACKUP_IMPORT_LIMITS, parseCollectionBackup } from './backup-import.js';
import { buildCollectionShareUrl, buildPublicCollectionUrl, createCollectionShare, deleteCollectionShare, getCollectionShare, getPublicCollectionStatus, loadPublicCollection, loadSharedCollection, readPublicCollectionUsername, readShareToken, restorePublicCollectionRoute, setCollectionShareEnabled, setPublicCollectionOpen } from './collection-share.js';
import { acknowledgeShelfCollaboration, cancelFriendRequest, createMemberClub, inviteToClub, leaveClub, loadMediaSocial, loadUserHub, removeClubMember, requestFriend, respondClubInvitation, respondFriendRequest, setShelfCollaborator, transferClubOwnership, unfriend } from './social.js';
import { applyMainWatchlistInterest, applyReactionToSnapshot, canonicalReactionWorkKey, mediaReactionIdentity, priorityInterestPresentation, setMediaLoveBatch, setMediaReaction } from './media-reactions.js';
import { avatarToneClass, clubInitials, collectionOwnerIdentity, personDisplayName, personInitial } from './identity.js';
import { clearCachedAccount, deleteCachedSection, invalidateLibrarySnapshot, readCachedSection, replaceCachedAccountSnapshot, writeCachedSnapshot } from './section-cache.js';
import { canMoveShelfItem, canonicalSets, createShelfDraft, membershipIdentity, moveToPosition, pairedShelfSegments, serializeShelfDraft, setShelfDraftDateOrder, SHELF_SET_SIZE, sortShelfDraftByStars, validateShelfDraft } from './shelf-order.js';
import { formatLoggedDate, normalizeLoggedDate } from './logged-date.js';
import { clearShelfMatchResumeForUser } from './shelf-match-refresh.js';
import { AccountPreferences, useAccountPreferences } from './AccountPreferences.jsx';
import LoggedDatePrompt from './LoggedDatePrompt.jsx';
import { WrappedInvite } from './WrappedInvite.jsx';
import { LoggedDateField } from './LoggedDateField.jsx';
import MediaActivity, { containLogDialogFocus } from './MediaActivity.jsx';
import { WhereToWatch } from './WhereToWatch.jsx';
import { mediaActivityActions, mediaActivityOriginShelf } from './media-activity.js';
import { ClubActivity, ClubFavourites } from './ClubHomeSections.jsx';
import { AddItemTitleSearch, useAddItemTitleSearch } from './AddItemTitleSearch.jsx';
import { pendingAddedMedia, reconcileAddedMedia, visibleMediaWithAdditions } from './add-item-save.js';
import { applyTitleMatch, clearTitleMatch } from './add-item-title.js';
import { ClubSectionNavigation } from './ClubSectionNavigation.jsx';
import { CLUB_ACTIVITY, CLUB_FAVOURITES, clubHomeSections, clubMediaItem, clubSectionLinks } from './club-home.js';
import { CHRISTMAS, eventInSeason, isHomeFeatureShelf, presentClubHome, sydneyCalendarDay } from './home-update.js';
import { ChristmasHat, ChristmasLights } from './ChristmasDecorations.jsx';
import { useHomeFeatures, useMediaActivityAvailability, useWrappedArchiveAvailability } from './use-home-features.js';
import { readHomeSection, useHomeSection } from './use-home-section.js';
import { scheduledHomeShelves } from './home-shelf-calendar.js';
import { attachViewerRatingsToSeasonalRows, matchHomeShelves } from './home-shelf-matching.js';
import { supabaseRpc } from './supabase.js';
import { indexShelfItems, sortShelfItems } from './media-index.js';
import { observeNearbyPoster, openingPosterPreloadUrl, prefersReducedData } from './poster-observer.js';
import { matchesMediaFacets } from './media-search.js';
import { libraryRequestKey, libraryViewState, ScopedRequestRegistry, selectLibrarySnapshot } from './library-loading.js';
import {
  buildEverythingEverywhereSequence,
  createFightClubSequenceController,
  drawerQuoteFor,
  heartTransformationFor,
  isWatchlistShelf,
  matchesEasterEgg,
  persistThenScheduleEasterEgg,
  playDrawerSequence,
  preloadRandomizerItems,
  successfulBinToast,
} from './easter-eggs.js';
import { MediaNote, MediaNoteFields, supportsMediaNotes } from './MediaNote.jsx';
import { LightweightMarkdown } from './LightweightMarkdown.jsx';
import {
  loadWatchlistRequestActions,
  loadWatchlistRequests,
  requestPriorityStampRemoval,
  requestWatchedItemMove,
  respondWatchlistRequest,
  watchlistRequestMessage,
} from './watchlist-requests.js';
import { bulkImportTerminology, copiedShelfName, filmLibrary, libraryDefaults, libraryMemoryKey, libraryTypeLabel, LIBRARY_TYPE_DETAILS, LIBRARY_TYPES, sortLibraries, validateLibraryDraft } from './library-system.js';
import { readRecentLibraryIds, recordRecentLibrary, resolveRecentLibraries, SHOW_RECENT_LIBRARIES_ON_MOBILE } from './recent-libraries.js';

function cls(...values) {
  return values.filter(Boolean).join(' ');
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function active(rows) {
  return (rows || []).filter((row) => !row.deleted_at);
}

const MAIN_WATCHLIST_ID = 'main-watchlist';
const AUTO_COLLAPSE_NAV_QUERY = '(max-width: 1280px)';
const LAST_PAGE_KEY_PREFIX = 'media-room:last-page:';
const MEDIA_SECTIONS = new Set(['screen', 'book', 'game']);

function scheduleIdle(work) {
  if (window.requestIdleCallback) return { id: window.requestIdleCallback(work), idle: true };
  return { id: window.setTimeout(work, 0), idle: false };
}

function cancelIdle(scheduled) {
  if (!scheduled) return;
  if (scheduled.idle) window.cancelIdleCallback?.(scheduled.id);
  else window.clearTimeout(scheduled.id);
}

function readLastPage(userId) {
  if (!userId) return null;
  try {
    const remembered = JSON.parse(window.localStorage.getItem(`${LAST_PAGE_KEY_PREFIX}${userId}`));
    if (!remembered?.collectionId) return null;
    return { collectionId: remembered.collectionId, section: MEDIA_SECTIONS.has(remembered.section) ? remembered.section : 'screen' };
  } catch {
    return null;
  }
}

function writeLastPage(userId, collectionId, section = 'screen') {
  if (!userId || !collectionId) return;
  try {
    window.localStorage.setItem(`${LAST_PAGE_KEY_PREFIX}${userId}`, JSON.stringify({
      collectionId,
      section: MEDIA_SECTIONS.has(section) ? section : 'screen',
    }));
  } catch {
    // Storage can be unavailable in strict privacy modes; navigation should still work normally.
  }
}

function shouldAutoFocusTextField() {
  return !window.matchMedia('(max-width: 580px), (hover: none) and (pointer: coarse)').matches;
}

function useEscape(onClose, active = true, keepHistoryEntry = false, replaceHistoryEntry = false) {
  const onCloseRef = useRef(onClose);
  const activeRef = useRef(active);
  const keepHistoryEntryRef = useRef(keepHistoryEntry);
  const dialogEntryIdRef = useRef(`media-room-dialog-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const historyCleanupRef = useRef(null);
  onCloseRef.current = onClose;
  activeRef.current = active;
  keepHistoryEntryRef.current = keepHistoryEntry;

  useEffect(() => {
    if (!active) return undefined;
    const close = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', close, true);
    return () => window.removeEventListener('keydown', close, true);
  }, [active, onClose]);

  useEffect(() => {
    const dialogEntryId = dialogEntryIdRef.current;
    const marker = { ...(window.history.state || {}), mediaRoomDialogEntry: dialogEntryId };
    let closedByHistory = false;
    window.clearTimeout(historyCleanupRef.current);
    if (window.history.state?.mediaRoomDialogEntry !== dialogEntryId) {
      if (replaceHistoryEntry && window.history.state?.mediaRoomDialogEntry) window.history.replaceState(marker, '', window.location.href);
      else window.history.pushState(marker, '', window.location.href);
    }

    const closeFromHistory = (event) => {
      if (event.state?.mediaRoomDialogEntry === dialogEntryId || !activeRef.current) return;
      if (keepHistoryEntryRef.current) window.history.pushState(marker, '', window.location.href);
      else closedByHistory = true;
      onCloseRef.current();
    };
    window.addEventListener('popstate', closeFromHistory);
    return () => {
      window.removeEventListener('popstate', closeFromHistory);
      if (!closedByHistory) historyCleanupRef.current = window.setTimeout(() => {
        if (window.history.state?.mediaRoomDialogEntry === dialogEntryId) window.history.back();
      }, 0);
    };
  }, []);
}

function readLastLibrary(collectionId) {
  if (!collectionId) return '';
  try { return window.localStorage.getItem(libraryMemoryKey(collectionId)) || ''; } catch { return ''; }
}

function writeLastLibrary(collectionId, libraryId) {
  if (!collectionId || !libraryId) return;
  try { window.localStorage.setItem(libraryMemoryKey(collectionId), libraryId); } catch { /* Storage is optional. */ }
}

function exportCollection(snapshot) {
  const payload = { exported_at: new Date().toISOString(), format: 'media-room/v1', collection: { id: snapshot.collectionId, title: snapshot.collectionTitle, owner_id: snapshot.ownerId, descriptions: snapshot.collectionDescriptions }, libraries: snapshot.libraries || [], shelves: snapshot.mediaShelves, media: snapshot.media };
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url; link.download = `${snapshot.collectionTitle.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()}-backup.json`; link.click(); URL.revokeObjectURL(url);
}

function normalizePlatform(value) {
  const platform = String(value || '').trim();
  if (/^xbox[- ]?pc$/i.test(platform)) return 'PC';
  if (/ubisoft connect/i.test(platform)) return 'Ubisoft';
  if (/xbox series x\/?s/i.test(platform)) return 'Xbox Series X';
  return platform;
}

function mediaSection(item) {
  if (item.type === 'book') return 'book';
  if (item.type === 'game') return 'game';
  if (item.type === 'other') return 'other';
  return 'screen';
}

function createShelfInLibrary(accessToken, collectionId, library, values, lastPosition) {
  return createShelf(accessToken, {
    collection_id: collectionId,
    library_id: library.id,
    section: library.type === 'other' ? 'screen' : library.type,
    ...values,
    show_in_main_watchlist: library.type === 'screen' ? values.show_in_main_watchlist : false,
    position: (lastPosition || 0) + 1000,
  });
}

function splitMediaValues(value) {
  if (Array.isArray(value)) return value.flatMap(splitMediaValues);
  return String(value || '')
    .split(/[,;|]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function displayMediaTag(value, isGame = false) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (/^blu[- ]?ray$/i.test(raw)) return 'Blu-ray';
  if (/^4k$/i.test(raw)) return '4K';
  return isGame ? normalizePlatform(raw) : raw;
}

function mediaDisplayTags(item) {
  const isGame = item.type === 'game';
  const source = isGame && item.platforms?.length ? item.platforms : item.format;
  return unique(splitMediaValues(source).map((value) => displayMediaTag(value, isGame)));
}

function mediaCardDisplayTags(item) {
  if (item.type === 'book') return item.creator?.trim() ? [item.creator.trim()] : [];
  return mediaDisplayTags(item);
}

function collectionShell(collection, section = 'screen') {
  const mainWatchlist = collection?.id === MAIN_WATCHLIST_ID;
  return {
    generatedAt: null,
    storage: 'supabase',
    schemaVersion: 2,
    collectionId: collection?.id,
    ownerId: collection?.owner_id || null,
    collectionTitle: mainWatchlist ? 'Main Watchlist' : (collection?.title || 'The media room'),
    collectionDescription: collection?.description || SECTION_NOTE_DEFAULTS.screen,
    collectionDescriptions: {
      screen: collection?.description || SECTION_NOTE_DEFAULTS.screen,
      book: SECTION_NOTE_DEFAULTS.book,
      game: SECTION_NOTE_DEFAULTS.game,
    },
    loadedSections: [],
    loadedLibraries: [],
    detailedSections: [],
    detailedLibraries: [],
    libraries: [],
    selectedLibrary: null,
    mediaShelves: [],
    media: [],
    mainWatchlist,
    pendingSection: section,
  };
}

function cardPosterUrl(url) {
  if (!url) return url;
  // TMDB originals are often several megabytes; w342 is ample for a 176px card
  // (including high-density displays). The drawer keeps the original URL.
  return url.replace(/\/t\/p\/(?:original|w\d+)\//, '/t/p/w342/');
}

function mediaSearchText(item) {
  return [item.title, item.creator, item.director, item.description, item.notes_spoiler ? null : item.notes, item.type, item.year, item.status, item.priority, item.format, item.runtime, ...(item.platforms || []), ...(item.genres || [])]
    .filter((value) => value !== null && value !== undefined)
    .join(' ')
    .toLowerCase();
}

const ADMIN_MAIN_CLUB_KEY = 'kits-media-admin-main-club';
const MAIN_WATCHLIST_CLUB_KEY = 'kits-media-main-watchlist-club';

function mediaTagTone(value, isGame = false) {
  const tag = String(value || '').trim();
  if (/^4k$/i.test(tag)) return 'format-4k';
  if (/^blu[- ]?ray$/i.test(tag)) return 'format-bluray';
  if (/^dvd$/i.test(tag)) return 'format-dvd';
  return isGame ? 'format-platform' : 'format-default';
}

function cleanImportedMediaTitle(value) {
  const title = String(value ?? '');
  return /^\d{4}\.0$/.test(title) ? title.slice(0, -2) : title;
}

function mostCompleteSnapshot(snapshots, fallback, { details = false } = {}) {
  const score = (snapshot) => details
    ? snapshot.media?.filter((item) => item.details_loaded).length || 0
    : (snapshot.media?.length || 0) + (snapshot.mediaShelves?.length || 0);
  return snapshots.filter(Boolean).reduce(
    (best, snapshot) => score(snapshot) > score(best) ? snapshot : best,
    fallback,
  );
}

function pickRandomItem(items) {
  return items[Math.floor(Math.random() * items.length)];
}

async function openRandomMedia(pool, originShelfId, { data, prepareDetails, openMedia, notify }) {
  if (!pool.length) {
    notify('Nothing matches the current media filters.');
    return;
  }
  const picked = pickRandomItem(pool);
  if (matchesEasterEgg(picked, 'everythingEverywhere')) {
    try {
      const prepared = await prepareDetails?.() || data;
      const selected = prepared.media.find((item) => item.item_id === picked.item_id) || picked;
      const sequence = buildEverythingEverywhereSequence(active(prepared.media), selected, {
        reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      });
      await preloadRandomizerItems(sequence);
      openMedia(selected.item_id, originShelfId, sequence, true);
      return;
    } catch { /* The original selection is still available. */ }
  }
  openMedia(picked.item_id, originShelfId, null, true);
}

const TvRoom = lazy(() => import('./tv/TvRoom.jsx'));
const WrappedRoom = lazy(() => import('./WrappedRoom.jsx'));
const HomeFeaturesDialog = lazy(() => import('./HomeFeaturesDialog.jsx'));
const TvCardDetails = memo(MediaCardDetails);

function Button({ children, className, icon: Icon, type = 'button', ...props }) {
  return (
    <button type={type} className={cls('button', className)} {...props}>
      {Icon && <Icon size={15} />}
      {children}
    </button>
  );
}

function Empty({ children }) {
  return <div className="empty-state">{children}</div>;
}

function ProviderCredits({ links = true }) {
  const credit = (label, href) => links ? <a href={href} target="_blank" rel="noreferrer">{label}</a> : label;
  return <span className="provider-credits">
    Poster data from {credit('TMDB', 'https://www.themoviedb.org/')}, {credit('Google Books', 'https://books.google.com/')}, {credit('Open Library', 'https://openlibrary.org/')}, {credit('RAWG', 'https://rawg.io/')} and {credit('SteamGridDB', 'https://www.steamgriddb.com/')}. This product uses the TMDB API but is not endorsed or certified by TMDB. Streaming availability from {credit('JustWatch', 'https://www.justwatch.com/au')}.
  </span>;
}

function WatchlistTitle({ title, clubs, selectedClubId, onChange, home }) {
  const hasClubChoices = clubs.length > 1;
  const selectorRef = useRef(null);
  const summaryRef = useRef(null);
  const closeSelector = (restoreFocus = false) => {
    if (selectorRef.current) selectorRef.current.open = false;
    if (restoreFocus) summaryRef.current?.focus();
  };
  useEffect(() => {
    const selector = selectorRef.current;
    const summary = summaryRef.current;
    const syncExpanded = () => summary?.setAttribute('aria-expanded', String(Boolean(selector?.open)));
    const closeOutside = (event) => {
      if (selector?.open && !selector.contains(event.target)) closeSelector();
    };
    selector?.addEventListener('toggle', syncExpanded);
    document.addEventListener('pointerdown', closeOutside);
    syncExpanded();
    return () => {
      selector?.removeEventListener('toggle', syncExpanded);
      document.removeEventListener('pointerdown', closeOutside);
    };
  }, [hasClubChoices]);
  if (clubs.length <= 1) return <h1>{title}</h1>;
  return <details ref={selectorRef} className="watchlist-title-selector" onKeyDown={(event) => {
    if ((event.key === 'Enter' || event.key === ' ') && event.target === summaryRef.current) {
      event.preventDefault();
      if (selectorRef.current) selectorRef.current.open = !selectorRef.current.open;
    } else if (event.key === 'Escape' && selectorRef.current?.open) {
      event.preventDefault();
      closeSelector(true);
    } else if (event.key === 'ArrowDown' && event.target === summaryRef.current) {
      event.preventDefault();
      if (selectorRef.current) selectorRef.current.open = true;
      window.requestAnimationFrame(() => selectorRef.current?.querySelector('.watchlist-title-menu button')?.focus());
    }
  }}>
    <summary ref={summaryRef} aria-haspopup="menu"><h1>{title}</h1><ChevronDown size={24} /></summary>
    <div className="watchlist-title-menu" role="menu">
      {clubs.map((club) => <button role="menuitemradio" aria-checked={club.id === selectedClubId} className={club.id === selectedClubId ? 'selected' : ''} key={club.id} onClick={() => { closeSelector(true); onChange(club.id); }}>{club.name} {home ? 'Club Page' : 'Watchlist'}</button>)}
    </div>
  </details>;
}

function LibrarySelector({ libraries = [], selectedLibrary, onChange }) {
  const selectorRef = useRef(null);
  const summaryRef = useRef(null);
  const SelectedTypeIcon = selectedLibrary?.type === 'screen' ? Film : selectedLibrary?.type === 'book' ? BookOpen : selectedLibrary?.type === 'game' ? Gamepad2 : ListOrdered;
  const closeSelector = (restoreFocus = false) => {
    if (selectorRef.current) selectorRef.current.open = false;
    if (restoreFocus) summaryRef.current?.focus();
  };
  useEffect(() => {
    const selector = selectorRef.current;
    const summary = summaryRef.current;
    const syncExpanded = () => summary?.setAttribute('aria-expanded', String(Boolean(selector?.open)));
    const closeOutside = (event) => {
      if (selector?.open && !selector.contains(event.target)) closeSelector();
    };
    selector?.addEventListener('toggle', syncExpanded);
    document.addEventListener('pointerdown', closeOutside);
    syncExpanded();
    return () => {
      selector?.removeEventListener('toggle', syncExpanded);
      document.removeEventListener('pointerdown', closeOutside);
    };
  }, []);

  return <details ref={selectorRef} className="library-title-selector" onKeyDown={(event) => {
    if ((event.key === 'Enter' || event.key === ' ') && event.target === summaryRef.current) {
      event.preventDefault();
      if (selectorRef.current) selectorRef.current.open = !selectorRef.current.open;
    } else if (event.key === 'Escape' && selectorRef.current?.open) {
      event.preventDefault();
      closeSelector(true);
    } else if (event.key === 'ArrowDown' && event.target === summaryRef.current) {
      event.preventDefault();
      if (selectorRef.current) selectorRef.current.open = true;
      window.requestAnimationFrame(() => selectorRef.current?.querySelector('.library-title-menu button')?.focus());
    }
  }}>
    <summary ref={summaryRef} aria-haspopup="menu"><span className="library-selector-label"><SelectedTypeIcon size={15} /><span>{selectedLibrary?.name || 'Choose library'}</span></span><ChevronDown size={19} /></summary>
    <div className="library-title-menu" role="menu">
      {sortLibraries(libraries.filter((library) => !library.deleted_at)).map((library) => {
        const TypeIcon = library.type === 'screen' ? Film : library.type === 'book' ? BookOpen : library.type === 'game' ? Gamepad2 : ListOrdered;
        return <button
          type="button"
          role="menuitemradio"
          aria-checked={library.id === selectedLibrary?.id}
          className={library.id === selectedLibrary?.id ? 'selected' : ''}
          key={library.id}
          onClick={() => {
            closeSelector(true);
            if (library.id !== selectedLibrary?.id) onChange(library.id);
          }}
        ><TypeIcon size={15} /><span>{library.name}</span></button>;
      })}
    </div>
  </details>;
}

function MultiSelect({ label, values, options, onChange }) {
  const selected = new Set(values);
  const display = !values.length
    ? label
    : values.length === 1
      ? (options.find(([value]) => value === values[0])?.[1] || values[0])
      : `${values.length} selected`;
  const toggle = (value) => {
    onChange(selected.has(value)
      ? values.filter((item) => item !== value)
      : [...values, value]);
  };

  return (
    <details className="multi-select">
      <summary><span>{display}</span><ChevronRight size={14} /></summary>
      <div className="multi-select-menu">
        <div className="multi-select-head">
          <span>{label}</span>
          {values.length > 0 && <button type="button" onClick={() => onChange([])}>Clear</button>}
        </div>
        {options.map(([value, optionLabel]) => (
          <label key={value}>
            <input type="checkbox" checked={selected.has(value)} onChange={() => toggle(value)} />
            <span>{optionLabel}</span>
          </label>
        ))}
        {!options.length && <small>No options available.</small>}
      </div>
    </details>
  );
}

function AdvancedSearchDialog({ filters, onClear, onClose }) {
  useEscape(onClose);
  return createPortal(<div className="modal-layer advanced-search-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section className="record-dialog advanced-search-dialog" role="dialog" aria-modal="true" aria-labelledby="advanced-search-title">
      <div className="dialog-head"><div><span className="eyebrow">REFINE RESULTS</span><h2 id="advanced-search-title">Advanced Search</h2></div><button type="button" onClick={onClose} aria-label="Close Advanced Search"><X size={17} /></button></div>
      <div className="advanced-search-body"><p>Choose any combination of filters. Results update immediately behind this dialog.</p><div className="advanced-filter-grid">{filters}</div></div>
      <div className="dialog-footer"><button className="secondary-button" type="button" onClick={onClear}>Clear filters</button><Button className="primary" onClick={onClose}>Done</Button></div>
    </section>
  </div>, document.body);
}

function InitialLoadingScreen() {
  // These timers belong to the placeholder and stop when content is ready.
  const [stage, setInitialLoadStage] = useState('brand');

  useEffect(() => {
    const skeletonTimer = window.setTimeout(() => setInitialLoadStage('skeleton'), 1200);
    const detailTimer = window.setTimeout(() => setInitialLoadStage('detailed'), 1600);
    return () => {
      window.clearTimeout(skeletonTimer);
      window.clearTimeout(detailTimer);
    };
  }, []);

  if (stage === 'brand') {
    return <div className="loading-screen opening-screen" role="status" aria-live="polite"><div className="brand-mark">KM</div><p>Opening Kit’s Media Room…</p></div>;
  }

  const detailed = stage === 'detailed';
  return <div className={cls('initial-skeleton', detailed && 'is-detailed')} role="status" aria-live="polite" aria-label="Opening Kit’s Media Room">
    <span className="skeleton-status">Preparing your Media Room…</span>
    <aside className="initial-skeleton-sidebar" aria-hidden="true">
      <div className="skeleton-brand"><span className="skeleton-brand-mark">KM</span><span><i className="skeleton-line wide" /><i className="skeleton-line medium" /></span></div>
      <div className="skeleton-nav-primary"><i className="skeleton-icon" /><i className="skeleton-line wide" /></div>
      <div className="skeleton-sidebar-detail skeleton-detail"><i className="skeleton-line label" />{[0, 1, 2, 3].map((item) => <span key={item}><i className="skeleton-avatar" /><i className="skeleton-line medium" /></span>)}</div>
    </aside>
    <section className="initial-skeleton-workspace" aria-hidden="true">
      <header className="initial-skeleton-topbar"><i className="skeleton-menu" /><i className="skeleton-search" /><span><i className="skeleton-top-action" /><i className="skeleton-top-action skeleton-detail" /><i className="skeleton-top-action" /></span></header>
      <main className="initial-skeleton-main">
        <section className="skeleton-hero"><i className="skeleton-hero-mark" /><div><i className="skeleton-line title" /><i className="skeleton-line wide" /></div><span className="skeleton-detail"><i className="skeleton-stat" /><i className="skeleton-stat" /></span></section>
        <div className="skeleton-tabs"><i /><i /><i /></div>
        <div className="skeleton-command"><i className="skeleton-search-field" /><i className="skeleton-filter-button" /></div>
        <section className="skeleton-shelf"><header><span><i className="skeleton-line heading" /><i className="skeleton-line medium skeleton-detail" /></span><i className="skeleton-pager" /></header><div className="skeleton-card-grid">{[0, 1, 2, 3, 4, 5, 6].map((item) => <article className={item > 2 ? 'skeleton-detail' : ''} key={item}><i className="skeleton-poster" /><i className="skeleton-line wide" /><i className="skeleton-line short skeleton-detail" /></article>)}</div></section>
        <section className="skeleton-shelf skeleton-secondary skeleton-detail"><header><span><i className="skeleton-line heading" /><i className="skeleton-line medium" /></span></header></section>
      </main>
    </section>
  </div>;
}

function SectionLoadingState({ branded = false, label = 'Main Watchlist' }) {
  const [stage, setStage] = useState(branded ? 'brand' : 'skeleton');
  useEffect(() => {
    if (!branded) return undefined;
    const skeletonTimer = window.setTimeout(() => setStage('skeleton'), 450);
    const detailTimer = window.setTimeout(() => setStage('detailed'), 850);
    return () => { window.clearTimeout(skeletonTimer); window.clearTimeout(detailTimer); };
  }, [branded]);

  if (stage === 'brand') {
    return <section className="watchlist-loading-brand" role="status" aria-live="polite"><div className="brand-mark">KM</div><p>Opening {label}…</p></section>;
  }
  return <section className={cls('section-loading-state', branded && 'watchlist-loading-skeleton', stage === 'detailed' && 'is-detailed')} aria-live="polite" aria-label={branded ? 'Loading ' + label : 'Loading section'}>
    <div className="section-loading-head"><i className="skeleton-line heading" /><i className="skeleton-line medium" /></div>
    <div className="section-loading-posters">{[0, 1, 2, 3, 4, 5, 6].map((item) => <span className={branded && item > 2 ? 'skeleton-detail' : ''} key={item}><i className="skeleton-poster" /><i className="skeleton-line wide" />{branded && <i className="skeleton-line medium skeleton-detail" />}</span>)}</div>
  </section>;
}

export default function App({ tv = false } = {}) {
  restorePublicCollectionRoute();
  const [recoveryOpen, setRecoveryOpen] = useState(() => consumeRecoverySessionFromUrl() || new URLSearchParams(window.location.search).get('auth') === 'recovery');
  const [shareToken] = useState(() => readShareToken());
  const [publicUsername] = useState(() => readPublicCollectionUsername());
  const sharedMode = Boolean(shareToken || publicUsername);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [mediaAdditions, setMediaAdditions] = useState([]);
  const [reviewAdditionId, setReviewAdditionId] = useState(null);
  const mediaAddRequests = useRef(new Set());
  const watchlistPromptedRequests = useRef(new Set());
  const [mobileNav, setMobileNav] = useState(false);
  const [navCollapsed, setNavCollapsed] = useState(() => window.matchMedia?.(AUTO_COLLAPSE_NAV_QUERY).matches ?? false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedMediaId, setSelectedMediaId] = useState(null);
  const [selectedMediaOriginShelfId, setSelectedMediaOriginShelfId] = useState(null);
  const [logItem, setLogItem] = useState(null);
  const [account, setAccount] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [featuresOpen, setFeaturesOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [datePrompt, setDatePrompt] = useState(null);
  const [wrappedClubId, setWrappedClubId] = useState(null);
  const [wrappedArchive, setWrappedArchive] = useState(false);
  const [wrappedDemo, setWrappedDemo] = useState(false);
  const [homeHeaderSlot, setHomeHeaderSlot] = useState(null);
  const [metadataRevision, setMetadataRevision] = useState(0);
  const [homeRefresh, setHomeRefresh] = useState(0);
  const [seasonalDetails, setSeasonalDetails] = useState(null);
  const [clubDrawer, setClubDrawer] = useState(null);
  const [accountOpen, setAccountOpen] = useState(() => new URLSearchParams(window.location.search).get('auth') === 'signin');
  const [shareOpen, setShareOpen] = useState(false);
  const [usersOpen, setUsersOpen] = useState(false);
  const [userHub, setUserHub] = useState(null);
  const [userHubReadyFor, setUserHubReadyFor] = useState(null);
  const [pendingWatchlistRequest, setPendingWatchlistRequest] = useState(null);
  const [watchlistRequestListOpen, setWatchlistRequestListOpen] = useState(false);
  const [watchlistRequestActions, setWatchlistRequestActions] = useState(null);
  const [watchlistRequestBusy, setWatchlistRequestBusy] = useState(false);
  const [collaborationInvitePopup, setCollaborationInvitePopup] = useState(null);
  const [mainWatchlistClubId, setMainWatchlistClubId] = useState(() => window.localStorage.getItem(MAIN_WATCHLIST_CLUB_KEY) || '');
  const [viewAsAdmin, setViewAsAdmin] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [adminClubs, setAdminClubs] = useState([]);
  const [adminClubsLoading, setAdminClubsLoading] = useState(false);
  const [adminClubsReadyFor, setAdminClubsReadyFor] = useState(null);
  const [adminMainClubId, setAdminMainClubId] = useState(() => window.localStorage.getItem(ADMIN_MAIN_CLUB_KEY) || '');
  const [confirmation, setConfirmation] = useState(null);
  const [fightClubPrompt, setFightClubPrompt] = useState(null);
  const [collections, setCollections] = useState([]);
  const [collectionsReadyFor, setCollectionsReadyFor] = useState(null);
  const [collectionLibrariesById, setCollectionLibrariesById] = useState({});
  const [recentLibrariesByCollection, setRecentLibrariesByCollection] = useState({});
  const [ownCollection, setOwnCollection] = useState(null);
  const [importDraft, setImportDraft] = useState(null);
  const [draggedCollectionId, setDraggedCollectionId] = useState(null);
  const [collectionDropTarget, setCollectionDropTarget] = useState(null);
  const [savingCollectionOrder, setSavingCollectionOrder] = useState(false);
  const [collectionsLoading, setCollectionsLoading] = useState(() => !sharedMode);
  const [collectionId, setCollectionId] = useState(null);
  const [collectionLoading, setCollectionLoading] = useState(false);
  const [libraryLoadStates, setLibraryLoadStates] = useState({});
  const [landingApplied, setLandingApplied] = useState(() => sharedMode);
  const [randomizerSelectionId, setRandomizerSelectionId] = useState(null);
  const snapshotCache = useRef(new Map());
  const mainWatchlistMemoryScope = useRef(null);
  const drawerSequenceVersion = useRef(0);
  const fightClubSequence = useRef(null);
  if (!fightClubSequence.current) {
    fightClubSequence.current = createFightClubSequenceController({
      onDialogChange: setFightClubPrompt,
      schedule: (work, delay) => window.setTimeout(work, delay),
      cancelSchedule: (timer) => window.clearTimeout(timer),
    });
  }

  useEffect(() => () => fightClubSequence.current?.cancel(), [account?.profile?.id]);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('library')) return;
    url.searchParams.delete('library');
    window.history.replaceState(window.history.state || {}, '', `${url.pathname}${url.search}${url.hash}`);
  }, []);

  useEffect(() => {
    const viewport = window.matchMedia?.(AUTO_COLLAPSE_NAV_QUERY);
    if (!viewport) return undefined;
    const collapseAtMediumWidth = (event) => { if (event.matches) setNavCollapsed(true); };
    viewport.addEventListener?.('change', collapseAtMediumWidth);
    return () => viewport.removeEventListener?.('change', collapseAtMediumWidth);
  }, []);
  const detailRequests = useRef(new Map());
  const [unavailableDetailId, setUnavailableDetailId] = useState(null);
  const sectionRequests = useRef(new ScopedRequestRegistry());
  const mainWatchlistRequests = useRef(new ScopedRequestRegistry());
  const sectionDetailRequests = useRef(new Map());
  const previousAccountScope = useRef(null);
  const collectionIdRef = useRef(null);
  const selectedLibraryRequest = useRef({ collectionId: null, libraryId: null, version: 0 });
  const libraryLoadSequence = useRef(0);
  const [pendingStarRatings, setPendingStarRatings] = useState(() => new Set());
  const starRatingSaves = useRef(new Set());
  const dataRef = useRef(null);
  const pendingLoves = useRef(new Map());
  const loveVersions = useRef(new Map());
  const loveFlushTimer = useRef(null);
  const loveActivityCount = useRef(0);
  const loveFlushChain = useRef(Promise.resolve());
  const flushPendingLovesRef = useRef(() => Promise.resolve());
  const latestRequest = useRef(0);
  const userSelectedCollection = useRef(false);
  const requestLoginHandled = useRef('');
  const collaborationLoginHandled = useRef('');
  const requestReturnToList = useRef(false);
  const pendingRequestOpenVersion = useRef(0);
  const rememberedSection = useRef('screen');
  const rememberedLibrary = useRef('');
  const accessToken = account?.session?.access_token;
  const accountScope = account?.profile?.id || 'public';
  const mediaAddSession = useRef(accessToken);
  mediaAddSession.current = accessToken;
  const canLoadUserHub = Boolean(accessToken && account?.profile?.approved_at && !account.profile.deactivated_at);
  const hubToken = canLoadUserHub ? accessToken : null;
  const currentHub = useRef(null);
  currentHub.current = { token: hubToken, readyFor: userHubReadyFor };
  const homeClubPending = Boolean(hubToken && userHubReadyFor !== hubToken);
  const memberClubs = hubToken && !homeClubPending ? (userHub?.clubs || []) : [];
  const selectedMainWatchlistClub = memberClubs.find((club) => club.id === mainWatchlistClubId) || memberClubs[0];
  const homeFeatures = useHomeFeatures(sharedMode ? null : account,
    data?.storage === 'supabase' || (!sharedMode && !data && Boolean(accessToken)));
  const homeNavLabel = 'Home';
  const activeClub = selectedMainWatchlistClub;
  const clubPageTitle = activeClub ? activeClub.name + ' Club Page' : 'Club Page';
  const mainWatchlistTitle = clubPageTitle;
  const showClubHome = Boolean(data?.mainWatchlist);
  const openingHome = !sharedMode && collectionId === MAIN_WATCHLIST_ID;
  const featurePreview = (...ids) => ids.some((id) => homeFeatures.enabled(id) && homeFeatures.preview[id] && !homeFeatures.live[id]);
  const notesAvailable = !tv && homeFeatures.enabled('notes_reviews');
  const notesPreview = featurePreview('notes_reviews');
  const placementPreview = featurePreview('new_item_placement');
  const datePreview = featurePreview('date_logged_prompt');
  const settingsPreview = featurePreview('account_settings') || datePreview || placementPreview;
  const canonicalTitlesAvailable = homeFeatures.enabled('canonical_titles');
  const canonicalTitlesPreview = featurePreview('canonical_titles');
  const canonicalIdentityAvailable = homeFeatures.enabled('canonical_identity');
  const canonicalIdentityPreview = featurePreview('canonical_identity');
  const lastCanonicalPreviewRef = useRef(canonicalTitlesPreview);
  const lastIdentityPreviewRef = useRef(canonicalIdentityPreview);
  const preferences = useAccountPreferences(accessToken, homeFeatures.enabled('account_settings'), settingsPreview);
  const itemPlacement = homeFeatures.enabled('new_item_placement') ? preferences.value.new_item_placement : 'end';
  const wrappedAvailable = Boolean(!tv && showClubHome && selectedMainWatchlistClub && accessToken && homeFeatures.enabled('wrapped_2026'));
  const archive = useWrappedArchiveAvailability({
    clubId: selectedMainWatchlistClub?.id, token: accessToken,
    enabled: Boolean(!tv && !sharedMode && selectedMainWatchlistClub && homeFeatures.enabled('wrapped_archive')),
    active: openingHome || accountOpen,
    preview: featurePreview('wrapped_archive'),
  });
  const archiveAvailable = Boolean(!tv && !sharedMode && selectedMainWatchlistClub && accessToken && archive.available);
  const activityPreview = Boolean(homeFeatures.admin && homeFeatures.preview.media_activity);
  const activityAvailability = useMediaActivityAvailability({
    token: accessToken, preview: activityPreview,
    enabled: Boolean(!tv && !sharedMode && homeFeatures.enabled('media_activity') && account?.profile?.approved_at && !account.profile.deactivated_at),
  });
  const activityCanRecord = activityAvailability?.recording_active === true;
  const activityAvailable = activityCanRecord || Boolean(activityPreview && activityAvailability);
  const wrappedVisible = !tv && (wrappedDemo ? homeFeatures.admin :
    (wrappedArchive ? archiveAvailable : wrappedAvailable) && wrappedClubId === selectedMainWatchlistClub?.id);
  const openWrapped = (archive) => {
    setWrappedArchive(archive);
    setWrappedClubId(selectedMainWatchlistClub.id);
  };
  const closeWrapped = () => {
    if (wrappedDemo) {
      setWrappedDemo(false);
      setFeaturesOpen('release');
      return;
    }
    setWrappedClubId(null);
    requestAnimationFrame(() => {
      if (wrappedArchive) {
        const accountButton = document.querySelector('.account-button');
        if (accountButton?.getClientRects().length) {
          accountButton.focus();
          return;
        }
      }
      const invites = document.querySelectorAll('[data-wrapped-invite]');
      [...invites].find((invite) => invite.getClientRects().length)?.focus();
    });
  };
  const answerDatePrompt = (answer) => {
    datePrompt?.resolve(answer);
    setDatePrompt(null);
  };
  useEffect(() => {
    if (!datePrompt && !preferencesOpen && !featuresOpen) return undefined;
    const onKeyDown = (event) => {
      if (!['Escape', 'BrowserBack', 'GoBack'].includes(event.key)) return;
      if (confirmation && !datePrompt) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (datePrompt) { datePrompt.resolve(null); setDatePrompt(null); }
      else { setPreferencesOpen(false); setFeaturesOpen(false); setAccountOpen(true); }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [datePrompt, preferencesOpen, featuresOpen, confirmation]);
  const askForLoggedDate = (item, destination) => {
    if (!destination?.datedItems || item.lists?.includes(destination.shelf_id) || !homeFeatures.enabled('date_logged_prompt')
      || (datePreview && data.ownerId !== account?.profile?.id) || !preferences.value.prompt_for_logged_date) {
      return Promise.resolve({ date: null, hide: false });
    }
    return new Promise((resolve) => setDatePrompt({ item, shelf: destination, resolve }));
  };
  const rememberPromptChoice = (answer) => {
    if (answer.hide) void preferences.save({ prompt_for_logged_date: false }).catch(() => setToast('The shelf change was saved. The Date Logged preference could not be saved.'));
  };
  const mainWatchlistOwnerIds = account?.profile?.id
    ? (selectedMainWatchlistClub?.member_ids || [account.profile.id])
    : undefined;
  const mainWatchlistScopeKey = mainWatchlistOwnerIds
    ? [selectedMainWatchlistClub?.id || '', ...[...mainWatchlistOwnerIds].sort()].join(',') : 'all';
  const homeDataScope = JSON.stringify([accountScope, mainWatchlistScopeKey]);
  const watchlistRequestKey = JSON.stringify([homeDataScope, accessToken]);
  const currentWatchlistRequestKey = useRef(watchlistRequestKey);
  currentWatchlistRequestKey.current = watchlistRequestKey;
  const mainWatchlistCacheScope = `main-watchlist:${mainWatchlistScopeKey}`;
  const homeDay = homeFeatures.day;
  const clubName = activeClub?.name;
  const clubMemberIds = activeClub?.member_ids;
  const viewerId = account?.profile?.id;
  const clubId = selectedMainWatchlistClub?.id;
  const homeScope = {
    clubId, token: accessToken, active: openingHome, members: mainWatchlistScopeKey, revision: homeRefresh,
  };
  const shelfRevision = metadataRevision + ':' + homeRefresh;
  const seasonalsEnabled = homeFeatures.enabled('seasonal_spotlights');
  const catalogue = useHomeSection('get_home_shelf_catalogue', {
    ...homeScope, enabled: seasonalsEnabled, preview: homeFeatures.preview.seasonal_spotlights === true,
    identityPreview: canonicalIdentityPreview,
    revision: shelfRevision + ':' + (canonicalIdentityPreview ? '1' : '0'),
  });
  // The catalogue already includes Christmas. The standalone RPC is only a
  // fallback when the catalogue is disabled or failed without usable data.
  const christmasFallback = homeFeatures.shelf && (!seasonalsEnabled || (catalogue.status === 'error' && !catalogue.rows));
  const viewerCollectionId = viewerId
    ? (
      (ownCollection?.owner_id === viewerId && ownCollection.id)
      || collections.find((collection) => collection.owner_id === viewerId)?.id
      || Object.entries(data?.collectionOwnerIds || {}).find(([, ownerId]) => ownerId === viewerId)?.[0]
      || null
    )
    : null;
  const christmas = useHomeSection('get_christmas_shelf', {
    ...homeScope, enabled: christmasFallback,
    identityPreview: canonicalIdentityPreview,
    revision: shelfRevision + ':' + (canonicalIdentityPreview ? '1' : '0'),
  });
  const viewerChristmasRatings = useHomeSection('viewer_screen_ratings', {
    ...homeScope,
    enabled: Boolean(christmasFallback && viewerCollectionId),
    scopeKey: viewerCollectionId,
    revision: shelfRevision + ':' + (canonicalIdentityAvailable ? '1' : '0') + ':' + (canonicalIdentityPreview ? '1' : '0'),
    load: (signal) => loadViewerScreenRatings({
      collectionId: viewerCollectionId,
      accessToken,
      cataloguePreview: canonicalTitlesPreview,
      identityEnabled: canonicalIdentityAvailable,
      identityPreview: canonicalIdentityPreview,
      signal,
    }),
  });
  const includeChristmasInJuly = homeFeatures.christmasInJulyShelf;
  const featuredShelves = useMemo(() => {
    if (!catalogue.rows) return undefined;
    const scheduled = scheduledHomeShelves(homeDay, { includeChristmasInJuly });
    if (eventInSeason(CHRISTMAS, homeDay)) scheduled.unshift(CHRISTMAS);
    return matchHomeShelves(scheduled, catalogue.rows, { viewerCollectionId });
  }, [catalogue.rows, homeDay, includeChristmasInJuly, viewerCollectionId]);
  const christmasItems = useMemo(() => (
    christmas.rows && !catalogue.rows
      ? attachViewerRatingsToSeasonalRows(christmas.rows, viewerChristmasRatings.rows || [], viewerCollectionId)
      : undefined
  ), [christmas.rows, catalogue.rows, viewerChristmasRatings.rows, viewerCollectionId]);

  const activityEnabled = !tv && homeFeatures.enabled('club_activity');
  const favouritesEnabled = !tv && homeFeatures.enabled('club_favourites');
  const clubActivityPreview = homeFeatures.preview.club_activity === true;
  const favouritesPreview = homeFeatures.preview.club_favourites === true;
  const clubActivityArgs = useMemo(() => ({
    target_club_id: clubId,
    device_preview: clubActivityPreview,
    ...(canonicalIdentityPreview ? { identity_preview: true } : {}),
    ...(notesPreview ? { notes_preview: true } : {}),
  }), [clubId, clubActivityPreview, canonicalIdentityPreview, notesPreview]);
  const activity = useHomeSection('get_club_activity', {
    ...homeScope, enabled: activityEnabled, scopeKey: clubActivityArgs, revision: `${homeRefresh}:${notesAvailable}`,
  });
  const favourites = useHomeSection('get_club_favourites', {
    ...homeScope, enabled: favouritesEnabled, preview: favouritesPreview,
    identityPreview: canonicalIdentityPreview,
  });
  const homeSnapshotReady = showClubHome && data.homeDataScope === homeDataScope
    && data.loadedSections?.includes('screen');
  const homeLoading = openingHome && (
    homeClubPending || (!homeSnapshotReady && !error) || (homeSnapshotReady && clubId && (homeFeatures.pending
      || [catalogue, christmas, viewerChristmasRatings, activity, favourites].some(({ status }) => status === 'pending')))
  );
  const viewData = useMemo(() => {
    if (!showClubHome) return data;
    if (homeLoading || !homeSnapshotReady) return collectionShell({ id: MAIN_WATCHLIST_ID });
    return presentClubHome(data, {
      clubName: clubName || 'Club', memberIds: clubMemberIds || (viewerId ? [viewerId] : []),
      day: homeDay, christmasItems, featuredShelves, viewerCollectionId,
    });
  }, [showClubHome, homeLoading, homeSnapshotReady, data, clubName, clubMemberIds, viewerId, homeDay, christmasItems, featuredShelves, viewerCollectionId]);
  const clubHome = !tv && homeSnapshotReady && clubId ? {
    id: clubId, day: homeDay, activity, activityEnabled, activityPreview: clubActivityPreview, notesAvailable,
    favourites, favouritesEnabled, favouritesPreview, identityPreview: canonicalIdentityPreview,
    navigation: homeFeatures.enabled('club_navigation'),
  } : null;
  const featuresVisible = featuresOpen && homeFeatures.admin;
  const preferencesVisible = preferencesOpen && homeFeatures.enabled('account_settings');
  const adminMemberClubs = adminClubs.filter((club) => club.member_ids.includes(account?.profile?.id));
  const friendOwnerIds = (userHub?.users || []).filter((user) => user.friend).map((user) => user.id);
  const memberViewOwnerIds = new Set([...adminMemberClubs.flatMap((club) => club.member_ids), ...friendOwnerIds]);
  if (account?.profile?.id) memberViewOwnerIds.add(account.profile.id);
  const collaborativeShelfIds = new Set((userHub?.shelf_collaboration_notifications || []).map((notification) => notification.shelf_id));
  const displayedCollections = account?.profile?.role === 'admin' && !viewAsAdmin
    ? collections.filter((collection) => collection.slug === 'kits-collection' || memberViewOwnerIds.has(collection.owner_id))
    : collections;
  const displayedCollectionIdsKey = displayedCollections.map((collection) => collection.id).join(',');

  const sameIdList = (left = [], right = []) => left.length === right.length && left.every((id, index) => id === right[index]);
  const recordRecentLibraryVisit = (targetCollectionId, libraryId) => {
    if (tv || sharedMode || !targetCollectionId || targetCollectionId === MAIN_WATCHLIST_ID || !libraryId) return;
    const next = recordRecentLibrary(accountScope, targetCollectionId, libraryId);
    setRecentLibrariesByCollection((current) => {
      if (sameIdList(current[targetCollectionId], next)) return current;
      return { ...current, [targetCollectionId]: next };
    });
  };

  useEffect(() => {
    if (tv || sharedMode || !displayedCollectionIdsKey) {
      setRecentLibrariesByCollection({});
      return;
    }
    const ids = displayedCollectionIdsKey.split(',').filter(Boolean);
    setRecentLibrariesByCollection(Object.fromEntries(ids.map((id) => [id, readRecentLibraryIds(accountScope, id)])));
  }, [tv, sharedMode, accountScope, displayedCollectionIdsKey]);

  useEffect(() => {
    if (tv || sharedMode || !displayedCollectionIdsKey) {
      setCollectionLibrariesById({});
      return undefined;
    }
    if (collectionsReadyFor !== accountScope) return undefined;
    let cancelled = false;
    const ids = displayedCollectionIdsKey.split(',').filter(Boolean);
    loadCollectionsLibraries({ collectionIds: ids, fresh: true, accessToken })
      .then((grouped) => {
        if (cancelled) return;
        setCollectionLibrariesById((current) => {
          const next = { ...current, ...grouped };
          const activeData = dataRef.current;
          if (activeData?.collectionId && !activeData.mainWatchlist && activeData.libraries?.length) {
            next[activeData.collectionId] = activeData.libraries.filter((library) => !library.deleted_at);
          }
          return next;
        });
      })
      .catch(() => {
        // Keep any currently loaded collection libraries; sidebar falls back cleanly without breaking navigation.
      });
    return () => { cancelled = true; };
  }, [tv, sharedMode, accountScope, accessToken, collectionsReadyFor, displayedCollectionIdsKey]);

  useEffect(() => {
    if (tv || sharedMode || !data?.collectionId || data.mainWatchlist || !data.libraries?.length) return;
    const liveLibraries = data.libraries.filter((library) => !library.deleted_at);
    setCollectionLibrariesById((current) => ({ ...current, [data.collectionId]: liveLibraries }));
  }, [tv, sharedMode, data?.collectionId, data?.mainWatchlist, data?.libraries]);

  useEffect(() => {
    if (tv || sharedMode || data?.storage !== 'supabase' || !data?.collectionId || data.mainWatchlist || !data?.selectedLibrary?.id) return;
    const activeLibrary = data.libraries?.find((library) => library.id === data.selectedLibrary.id && !library.deleted_at);
    if (!activeLibrary) return;
    recordRecentLibraryVisit(data.collectionId, activeLibrary.id);
  }, [tv, sharedMode, accountScope, data?.storage, data?.collectionId, data?.mainWatchlist, data?.selectedLibrary?.id, data?.libraries]);

  const cacheSnapshot = (snapshot, requestedCollectionId = null) => {
    if (snapshot?.collectionId) {
      snapshotCache.current.set(snapshot.collectionId, snapshot);
      if (snapshot.mainWatchlist) mainWatchlistMemoryScope.current = mainWatchlistScopeKey;
    }
    if (!requestedCollectionId) snapshotCache.current.set('default', snapshot);
    if (!sharedMode) void writeCachedSnapshot({ accountScope, scope: snapshot.mainWatchlist ? mainWatchlistCacheScope : 'collection' }, snapshot);
  };

  const clearSnapshotCaches = ({ persistent = false } = {}) => {
    snapshotCache.current.clear();
    mainWatchlistMemoryScope.current = null;
    sectionRequests.current.clear();
    mainWatchlistRequests.current.clear();
    sectionDetailRequests.current.clear();
    detailRequests.current.clear();
    setLibraryLoadStates({});
    if (persistent) return clearCachedAccount(accountScope);
  };

  const replaceAccountCaches = (snapshot) => {
    snapshotCache.current.clear();
    if (snapshot?.collectionId) snapshotCache.current.set(snapshot.collectionId, snapshot);
    mainWatchlistMemoryScope.current = snapshot?.mainWatchlist ? mainWatchlistScopeKey : null;
    void replaceCachedAccountSnapshot({
      accountScope, scope: snapshot?.mainWatchlist ? mainWatchlistCacheScope : 'collection',
    }, snapshot);
  };

  dataRef.current = data;
  collectionIdRef.current = collectionId;

  const applyPendingLoves = (snapshot) => {
    if (!snapshot?.media?.length || !account?.profile) return snapshot;
    const person = { id: account.profile.id, username: account.profile.username, display_name: account.profile.display_name };
    return [...pendingLoves.current.values()].reduce(
      (next, change) => applyReactionToSnapshot(next, change.item, 'like', change.enabled, person, canonicalIdentityAvailable),
      snapshot,
    );
  };

  const updateLoveSnapshots = (item, enabled, person) => {
    const current = dataRef.current;
    if (current?.media) {
      const optimistic = applyReactionToSnapshot(current, item, 'like', enabled, person, canonicalIdentityAvailable);
      dataRef.current = optimistic;
      setData(optimistic);
    }
    for (const [key, snapshot] of snapshotCache.current) {
      if (snapshot?.media) {
        const updated = applyReactionToSnapshot(snapshot, item, 'like', enabled, person, canonicalIdentityAvailable);
        snapshotCache.current.set(key, updated);
        if (!sharedMode) void writeCachedSnapshot({ accountScope, scope: updated.mainWatchlist ? mainWatchlistCacheScope : 'collection' }, updated);
      }
    }
  };

  const flushPendingLoves = async () => {
    if (loveFlushTimer.current) window.clearTimeout(loveFlushTimer.current);
    loveFlushTimer.current = null;
    loveActivityCount.current = 0;
    const batch = [...pendingLoves.current.values()];
    if (!batch.length || !accessToken || !account?.profile) return true;
    pendingLoves.current.clear();
    loveFlushChain.current = loveFlushChain.current
      .catch(() => undefined)
      .then(() => canonicalIdentityPreview ? setMediaLoveBatch(accessToken, batch, true) : setMediaLoveBatch(accessToken, batch))
      .catch(() => {
        const person = { id: account.profile.id, username: account.profile.username, display_name: account.profile.display_name };
        for (const change of batch) {
          if (loveVersions.current.get(change.identity) !== change.version) continue;
          updateLoveSnapshots(change.item, change.initialEnabled, person);
        }
        setToast(batch.length === 1
          ? 'Love could not be saved. Previous state restored.'
          : `${batch.length} loves could not be saved. Previous states restored.`);
        throw new Error('Love batch could not be saved.');
      });
    try {
      await loveFlushChain.current;
      return true;
    } catch {
      // The queued rollback above already restored only still-current changes.
      return false;
    }
  };
  flushPendingLovesRef.current = flushPendingLoves;

  const queueLove = (item, enabled) => {
    const person = { id: account.profile.id, username: account.profile.username, display_name: account.profile.display_name };
    const identity = canonicalIdentityAvailable ? canonicalReactionWorkKey(item) : mediaReactionIdentity(item);
    const existing = pendingLoves.current.get(identity);
    const version = (loveVersions.current.get(identity) || 0) + 1;
    loveVersions.current.set(identity, version);
    pendingLoves.current.set(identity, {
      identity,
      item,
      mediaItemId: item.database_id,
      enabled,
      initialEnabled: existing?.initialEnabled ?? (item.likes || []).some((entry) => entry.id === account.profile.id),
      version,
    });
    updateLoveSnapshots(item, enabled, person);
    setToast(enabled ? 'Loved.' : 'Love removed.');
    loveActivityCount.current += 1;
    if (loveFlushTimer.current) window.clearTimeout(loveFlushTimer.current);
    const delay = Math.min(700 + (loveActivityCount.current * 180), 2_200);
    loveFlushTimer.current = window.setTimeout(() => flushPendingLovesRef.current(), delay);
  };

  const refresh = async ({ fresh = false, notify = false, targetCollectionId = collectionId } = {}) => {
    const request = ++latestRequest.current;
    if (fresh) {
      setRefreshing(true);
      if (targetCollectionId === MAIN_WATCHLIST_ID) setHomeRefresh((current) => current + 1);
    }
    try {
      const initialSection = rememberedSection.current;
      const initialLibraryId = targetCollectionId && targetCollectionId !== MAIN_WATCHLIST_ID
        ? (rememberedLibrary.current || readLastLibrary(targetCollectionId))
        : '';
      let restoredCache = null;
      if (!sharedMode && targetCollectionId && !fresh) {
        const memory = snapshotCache.current.get(targetCollectionId);
        const memoryMatchesScope = targetCollectionId !== MAIN_WATCHLIST_ID || mainWatchlistMemoryScope.current === mainWatchlistScopeKey;
        if (memoryMatchesScope && (
          (initialLibraryId ? memory?.loadedLibraries?.includes(initialLibraryId) : memory?.loadedSections?.includes(initialSection))
          || (targetCollectionId === MAIN_WATCHLIST_ID && memory?.mainWatchlist)
        )) {
          const memorySelected = targetCollectionId !== MAIN_WATCHLIST_ID && initialLibraryId
            ? selectLibrarySnapshot(memory, initialLibraryId)
            : memory;
          dataRef.current = memorySelected;
          setData(memorySelected);
          setLoading(false);
          setCollectionLoading(false);
          restoredCache = { snapshot: memorySelected, stale: false };
        } else {
          const cached = await readCachedSection({
            accountScope,
            collectionId: targetCollectionId,
            section: targetCollectionId === MAIN_WATCHLIST_ID ? 'screen' : initialSection,
            libraryId: targetCollectionId === MAIN_WATCHLIST_ID ? null : initialLibraryId,
            scope: targetCollectionId === MAIN_WATCHLIST_ID ? mainWatchlistCacheScope : 'collection',
          });
          if (request !== latestRequest.current) return;
          if (cached?.snapshot) {
            const hydratedBase = targetCollectionId === MAIN_WATCHLIST_ID
              ? applyPendingLoves({ ...cached.snapshot, homeDataScope })
              : mergeLoadedSection(targetCollectionId, cached.snapshot, { fromCache: true });
            const hydrated = targetCollectionId !== MAIN_WATCHLIST_ID && initialLibraryId
              ? selectLibrarySnapshot(hydratedBase, initialLibraryId)
              : hydratedBase;
            if (targetCollectionId === MAIN_WATCHLIST_ID) {
              snapshotCache.current.set(targetCollectionId, hydrated);
              mainWatchlistMemoryScope.current = mainWatchlistScopeKey;
            }
            dataRef.current = hydrated;
            setData(hydrated);
            setLoading(false);
            setCollectionLoading(false);
            restoredCache = cached;
          }
        }
      }
      if (restoredCache && !restoredCache.stale) {
        if (request !== latestRequest.current) return restoredCache.snapshot;
        setError('');
        return dataRef.current || restoredCache.snapshot;
      }
      let loadedSnapshot;
      if (sharedMode) loadedSnapshot = publicUsername ? await loadPublicCollection(publicUsername) : await loadSharedCollection(shareToken);
      else if (targetCollectionId === MAIN_WATCHLIST_ID) loadedSnapshot = await fetchMainWatchlist({ fresh });
      else if (targetCollectionId) {
        loadedSnapshot = await fetchSection(targetCollectionId, initialSection, { fresh, libraryId: initialLibraryId });
      } else {
        loadedSnapshot = await loadMediaSnapshot({ fresh, section: initialSection, accessToken });
      }
      if (targetCollectionId === MAIN_WATCHLIST_ID && request !== latestRequest.current) return;
      const progressiveSnapshot = !sharedMode && loadedSnapshot?.collectionId !== MAIN_WATCHLIST_ID && dataRef.current?.collectionId === loadedSnapshot?.collectionId
        ? mergeSectionSnapshot(dataRef.current, loadedSnapshot)
        : loadedSnapshot;
      const scopedSnapshot = applyMainWatchlistInterest(
        progressiveSnapshot,
        mainWatchlistMemoryScope.current === mainWatchlistScopeKey
          ? snapshotCache.current.get(MAIN_WATCHLIST_ID)
          : null,
      );
      const snapshot = applyPendingLoves(selectLibrarySnapshot(scopedSnapshot, initialLibraryId));
      if (!sharedMode) {
        cacheSnapshot(snapshot, targetCollectionId);
        if (fresh && snapshot.collectionId !== MAIN_WATCHLIST_ID) snapshotCache.current.delete(MAIN_WATCHLIST_ID);
      }
      if (request !== latestRequest.current) return;
      setData(snapshot);
      setError('');
      if (notify) setToast('Public media data refreshed.');
    } catch (loadError) {
      if (request !== latestRequest.current) return;
      const kitCollectionId = collections.find((collection) => collection.slug === 'kits-collection')?.id;
      if (!sharedMode && !dataRef.current && targetCollectionId === kitCollectionId) {
        try {
          const fallback = await loadMediaSnapshot({ fresh, section: rememberedSection.current, accessToken });
          if (request === latestRequest.current) {
            setData(fallback);
            setError('');
            return;
          }
        } catch {
          // Preserve the original foreground error below.
        }
      }
      setError(loadError.message);
    } finally {
      if (request === latestRequest.current) {
        setLoading(false);
        setRefreshing(false);
        setCollectionLoading(false);
      }
    }
  };

  const mergeLoadedSection = (collectionId, loaded, { fromCache = false } = {}) => {
    const current = dataRef.current?.collectionId === collectionId
      ? dataRef.current
      : snapshotCache.current.get(collectionId);
    // A cached library can carry older navigation settings than the collection already on screen.
    const incoming = fromCache && current?.libraries?.length ? { ...loaded, libraries: current.libraries } : loaded;
    const sectionSnapshot = current ? mergeSectionSnapshot(current, incoming) : incoming;
    const scopedSnapshot = applyMainWatchlistInterest(
      sectionSnapshot,
      mainWatchlistMemoryScope.current === mainWatchlistScopeKey
        ? snapshotCache.current.get(MAIN_WATCHLIST_ID)
        : null,
    );
    const merged = applyPendingLoves(scopedSnapshot);
    cacheSnapshot(merged, collectionId);
    if (dataRef.current?.collectionId === collectionId || collectionId === collectionIdRef.current) {
      dataRef.current = merged;
      setData(merged);
    }
    return merged;
  };

  const fetchSection = (targetCollectionId, section, { fresh = false, token = accessToken, libraryId = null } = {}) => {
    const requestKey = libraryRequestKey(accountScope, targetCollectionId, libraryId || section);
    return sectionRequests.current.run(
      requestKey,
      () => loadMediaSnapshot({ fresh, collectionId: targetCollectionId, libraryId, section, accessToken: token, preferLibraryRpc: !tv, cataloguePreview: canonicalTitlesPreview, identityPreview: canonicalIdentityPreview }),
      {
        supersede: fresh,
        onResolve: (loaded) => mergeLoadedSection(targetCollectionId, loaded),
      },
    ).catch((error) => {
      if (import.meta.env.DEV) console.warn(`[Media Room] Library request failed for ${targetCollectionId}/${libraryId || section}.`, error);
      throw error;
    });
  };

  const fetchMainWatchlist = ({ fresh = false } = {}) => {
    return mainWatchlistRequests.current.run(watchlistRequestKey, async ({ signal }) => {
      const snapshot = await loadMediaSnapshot({
        fresh, collectionId: MAIN_WATCHLIST_ID, section: 'screen', accessToken, mainWatchlistOwnerIds, mainWatchlistClubId: clubId, cataloguePreview: canonicalTitlesPreview, identityEnabled: canonicalIdentityAvailable, identityPreview: canonicalIdentityPreview, signal,
      });
      return { ...snapshot, homeDataScope };
    }, {
      supersede: fresh,
      onResolve: (snapshot) => {
        if (currentWatchlistRequestKey.current !== watchlistRequestKey) return;
        cacheSnapshot(snapshot, MAIN_WATCHLIST_ID);
        const current = dataRef.current;
        if (current?.collectionId && !current.mainWatchlist) {
          const enriched = applyMainWatchlistInterest(current, snapshot);
          if (enriched !== current) {
            dataRef.current = enriched;
            setData(enriched);
            cacheSnapshot(enriched, enriched.collectionId);
          }
        }
      },
    });
  };

  const loadSection = async (section, { collection: requestedCollectionId = dataRef.current?.collectionId, fresh = false } = {}) => {
    if (!requestedCollectionId || requestedCollectionId === MAIN_WATCHLIST_ID) return dataRef.current;
    const memory = dataRef.current?.collectionId === requestedCollectionId
      ? dataRef.current
      : snapshotCache.current.get(requestedCollectionId);
    if (!fresh && memory?.loadedSections?.includes(section)) return memory;

    let cached = null;
    if (!fresh && !sharedMode) {
      cached = await readCachedSection({ accountScope, collectionId: requestedCollectionId, section });
      if (cached?.snapshot) mergeLoadedSection(requestedCollectionId, cached.snapshot, { fromCache: true });
    }

    const network = fetchSection(requestedCollectionId, section, { fresh });
    if (cached?.snapshot) {
      void network.catch(() => null);
      return snapshotCache.current.get(requestedCollectionId) || cached.snapshot;
    }
    return network;
  };

  const loadLibrary = async (libraryId, { collection: requestedCollectionId = dataRef.current?.collectionId, fresh = false, select = true, navigate = false } = {}) => {
    if (!requestedCollectionId || requestedCollectionId === MAIN_WATCHLIST_ID || !libraryId) return dataRef.current;
    const loadKey = libraryRequestKey(accountScope, requestedCollectionId, libraryId);
    const operationId = ++libraryLoadSequence.current;
    let memory = dataRef.current?.collectionId === requestedCollectionId
      ? dataRef.current
      : snapshotCache.current.get(requestedCollectionId);

    let selectionVersion = selectedLibraryRequest.current.version;
    const selectIfCurrent = (snapshot) => {
      if (!select) return snapshot;
      const target = selectedLibraryRequest.current;
      if (target.collectionId !== requestedCollectionId || target.libraryId !== libraryId || target.version !== selectionVersion) return snapshot;
      const selected = selectLibrarySnapshot(snapshot, libraryId);
      if (dataRef.current?.collectionId === requestedCollectionId) {
        dataRef.current = selected;
        setData(selected);
      }
      return selected;
    };

    if (select) {
      selectionVersion += 1;
      selectedLibraryRequest.current = { collectionId: requestedCollectionId, libraryId, version: selectionVersion };
      const immediate = selectLibrarySnapshot(memory, libraryId);
      if (immediate?.selectedLibrary?.id === libraryId && dataRef.current?.collectionId === requestedCollectionId) {
        dataRef.current = immediate;
        setData(immediate);
      }
      rememberedLibrary.current = libraryId;
      writeLastLibrary(requestedCollectionId, libraryId);
      if (navigate) {
        window.history.pushState({
          ...(window.history.state || {}),
          mediaRoomNavigation: { collectionId: requestedCollectionId, libraryId, section: memory?.libraries?.find((entry) => entry.id === libraryId)?.type || 'screen' },
        }, '', window.location.href);
      }
    }

    if (!fresh && memory?.loadedLibraries?.includes(libraryId)) {
      setLibraryLoadStates((current) => ({ ...current, [loadKey]: { status: 'success', error: '', requestId: operationId } }));
      return selectIfCurrent(memory);
    }

    let cached = null;
    if (!fresh && !sharedMode) {
      setLibraryLoadStates((current) => ({ ...current, [loadKey]: { status: 'restoring', error: '', requestId: operationId } }));
      cached = await readCachedSection({ accountScope, collectionId: requestedCollectionId, libraryId });
      if (cached?.snapshot) {
        memory = mergeLoadedSection(requestedCollectionId, cached.snapshot, { fromCache: true });
        selectIfCurrent(memory);
        if (!cached.stale) {
          setLibraryLoadStates((current) => current[loadKey]?.requestId === operationId
            ? { ...current, [loadKey]: { ...current[loadKey], status: 'success', error: '' } }
            : current);
          return memory;
        }
      }
    }

    setLibraryLoadStates((current) => ({
      ...current,
      [loadKey]: { status: 'loading', error: '', requestId: operationId },
    }));
    try {
      const loaded = await fetchSection(requestedCollectionId, 'screen', { fresh: fresh || Boolean(cached?.stale), libraryId });
      const merged = snapshotCache.current.get(requestedCollectionId) || loaded;
      const selected = selectIfCurrent(merged);
      setLibraryLoadStates((current) => current[loadKey]?.requestId === operationId
        ? { ...current, [loadKey]: { ...current[loadKey], status: 'success', error: '' } }
        : current);
      cacheSnapshot(selected, requestedCollectionId);
      return selected;
    } catch (loadError) {
      setLibraryLoadStates((current) => current[loadKey]?.requestId === operationId
        ? {
          ...current,
          [loadKey]: { ...current[loadKey], status: 'error', error: loadError?.message || 'That library could not be loaded.' },
        }
        : current);
      throw loadError;
    }
  };

  const invalidateLibrary = (libraryId, requestedCollectionId = dataRef.current?.collectionId) => {
    if (!libraryId || !requestedCollectionId) return;
    sectionRequests.current.delete(libraryRequestKey(accountScope, requestedCollectionId, libraryId));
    const loadKey = libraryRequestKey(accountScope, requestedCollectionId, libraryId);
    setLibraryLoadStates((states) => {
      const next = { ...states };
      delete next[loadKey];
      return next;
    });
    const current = dataRef.current?.collectionId === requestedCollectionId
      ? dataRef.current
      : snapshotCache.current.get(requestedCollectionId);
    if (current?.loadedLibraries?.includes(libraryId)) {
      const invalidated = invalidateLibrarySnapshot(current, libraryId);
      cacheSnapshot(invalidated, requestedCollectionId);
      if (dataRef.current?.collectionId === requestedCollectionId) {
        dataRef.current = invalidated;
        setData(invalidated);
      }
    }
    if (!sharedMode) return deleteCachedSection({ accountScope, collectionId: requestedCollectionId, libraryId });
  };

  const saveLibraryOrder = async (targetCollectionId, ordered) => {
    await reorderCollectionLibraries(accessToken, targetCollectionId, ordered);
    const current = dataRef.current;
    if (current?.collectionId !== targetCollectionId) return;
    const positions = new Map(ordered.map((id, index) => [id, index + 1]));
    const next = {
      ...current,
      libraries: (current.libraries || []).map((library) => positions.has(library.id)
        ? { ...library, navigationPosition: positions.get(library.id) }
        : library),
    };
    dataRef.current = next;
    setData(next);
    cacheSnapshot(next, targetCollectionId);
    await Promise.all(next.libraries.filter((library) => !next.loadedLibraries?.includes(library.id))
      .map((library) => deleteCachedSection({ accountScope, collectionId: targetCollectionId, libraryId: library.id })));
    setToast('Library order saved.');
  };

  const clearUnloadedShelfCaches = (collection, type) => Promise.all(
    (collection.libraries || [])
      .filter((library) => library.type === type && !collection.loadedLibraries?.includes(library.id))
      .map((library) => deleteCachedSection({ accountScope, collectionId: collection.collectionId, libraryId: library.id })),
  );

  const ensureSectionDetails = async (section, requestedLibraryId = dataRef.current?.selectedLibrary?.id) => {
    const current = dataRef.current;
    if (!current || current.storage !== 'supabase' || current.mainWatchlist) return current;
    if (requestedLibraryId && current.detailedLibraries?.includes(requestedLibraryId)) return current;
    if (!requestedLibraryId && current.detailedSections?.includes(section)) return current;
    const requestedCollectionId = current.collectionId;
    const requestedAccountScope = accountScope;
    const requestKey = `${requestedAccountScope}:${requestedCollectionId}:${requestedLibraryId || section}`;
    let request = sectionDetailRequests.current.get(requestKey);
    if (!request) {
      request = loadSectionDetails({ collectionId: requestedCollectionId, section, libraryId: requestedLibraryId, accessToken, cataloguePreview: canonicalTitlesPreview, identityPreview: canonicalIdentityPreview });
      sectionDetailRequests.current.set(requestKey, request);
    }
    let rows;
    try {
      rows = await request;
    } finally {
      if (sectionDetailRequests.current.get(requestKey) === request) sectionDetailRequests.current.delete(requestKey);
    }
    if (previousAccountScope.current && previousAccountScope.current !== requestedAccountScope) return dataRef.current;
    const target = dataRef.current?.collectionId === requestedCollectionId
      ? dataRef.current
      : snapshotCache.current.get(requestedCollectionId);
    if (!target) return dataRef.current;
    const detailsById = new Map(rows.map((row) => [row.id, row]));
    const merged = {
      ...target,
      detailedSections: [...new Set([...(target.detailedSections || []), section])],
      detailedLibraries: requestedLibraryId
        ? [...new Set([...(target.detailedLibraries || []), requestedLibraryId])]
        : target.detailedLibraries || [],
      media: target.media.map((item) => detailsById.has(item.database_id)
        ? { ...item, ...detailsById.get(item.database_id), details_loaded: true }
        : item),
    };
    cacheSnapshot(merged, merged.collectionId);
    if (dataRef.current?.collectionId === requestedCollectionId) {
      dataRef.current = merged;
      setData(merged);
    }
    return merged;
  };

  const prepareCollection = async ({ details = false } = {}) => {
    const current = dataRef.current;
    if (current?.storage !== 'supabase' || current.mainWatchlist || sharedMode) return current;
    const libraries = active(current.libraries);
    if (libraries.length) {
      await Promise.all(libraries.map(async (library) => {
        await loadLibrary(library.id, { select: false });
        if (details && dataRef.current?.collectionId === current.collectionId) await ensureSectionDetails(library.type, library.id);
      }));
    } else {
      await Promise.all([...MEDIA_SECTIONS].map(async (section) => {
        await loadSection(section);
        if (details && dataRef.current?.collectionId === current.collectionId) await ensureSectionDetails(section);
      }));
    }
    return dataRef.current?.collectionId === current.collectionId ? dataRef.current : null;
  };

  const openGlobalSearch = () => {
    setSearchOpen(true);
    void prepareCollection({ details: true }).catch(() => setToast('Some collection search details could not be loaded.'));
  };

  const selectCollection = (nextCollectionId, { userInitiated = true, historyMode = userInitiated ? 'push' : 'none', libraryId = null } = {}) => {
    const requestedLibraryId = nextCollectionId === MAIN_WATCHLIST_ID ? '' : (libraryId || '');
    if (nextCollectionId === collectionIdRef.current || nextCollectionId === dataRef.current?.collectionId) {
      if (requestedLibraryId && nextCollectionId !== MAIN_WATCHLIST_ID) {
        if (!tv && !sharedMode) recordRecentLibraryVisit(nextCollectionId, requestedLibraryId);
        setMobileNav(false);
        if (requestedLibraryId !== dataRef.current?.selectedLibrary?.id) {
          void loadLibrary(requestedLibraryId, { collection: nextCollectionId, navigate: historyMode !== 'none' })
            .catch(() => setToast('That library could not be loaded.'));
        }
      } else {
        setMobileNav(false);
      }
      return;
    }
    if (userInitiated) {
      userSelectedCollection.current = true;
      rememberedSection.current = 'screen';
      rememberedLibrary.current = nextCollectionId === MAIN_WATCHLIST_ID ? '' : (requestedLibraryId || readLastLibrary(nextCollectionId));
      if (!sharedMode && requestedLibraryId) writeLastLibrary(nextCollectionId, requestedLibraryId);
      if (!tv && !sharedMode && requestedLibraryId) recordRecentLibraryVisit(nextCollectionId, requestedLibraryId);
      if (!sharedMode) writeLastPage(tv ? `tv:${accountScope}` : account?.profile?.id, nextCollectionId, 'screen');
    }
    const cached = nextCollectionId === MAIN_WATCHLIST_ID && mainWatchlistMemoryScope.current !== mainWatchlistScopeKey
      ? null
      : snapshotCache.current.get(nextCollectionId);
    const navigationCollection = nextCollectionId === MAIN_WATCHLIST_ID
      ? { id: MAIN_WATCHLIST_ID, title: 'Main Watchlist' }
      : collections.find((row) => row.id === nextCollectionId);
    setCollectionId(nextCollectionId);
    if (historyMode !== 'none') {
      const historyMethod = historyMode === 'replace' ? 'replaceState' : 'pushState';
      window.history[historyMethod]({
        ...(window.history.state || {}),
        mediaRoomNavigation: {
          collectionId: nextCollectionId,
          libraryId: rememberedLibrary.current || readLastLibrary(nextCollectionId),
          section: rememberedSection.current,
        },
      }, '', window.location.href);
    }
    selectedLibraryRequest.current = {
      collectionId: nextCollectionId,
      libraryId: rememberedLibrary.current || readLastLibrary(nextCollectionId),
      version: selectedLibraryRequest.current.version + 1,
    };
    drawerSequenceVersion.current += 1;
    setRandomizerSelectionId(null);
    setSelectedMediaId(null);
    setSelectedMediaOriginShelfId(null);
    setLogItem(null);
    setError('');
    const targetLibraryId = nextCollectionId === MAIN_WATCHLIST_ID ? '' : (rememberedLibrary.current || readLastLibrary(nextCollectionId));
    const cachedSelected = cached && nextCollectionId !== MAIN_WATCHLIST_ID && targetLibraryId
      ? selectLibrarySnapshot(cached, targetLibraryId)
      : cached;
    const cachedLibraryReady = Boolean(cached && (
      nextCollectionId === MAIN_WATCHLIST_ID
      || (targetLibraryId ? cached.loadedLibraries?.includes(targetLibraryId) : cached.loadedSections?.includes(rememberedSection.current))
    ));
    const immediate = cachedSelected || collectionShell(navigationCollection, rememberedSection.current);
    dataRef.current = immediate;
    setData(immediate);
    setCollectionLoading(!cached);
    if (cached && !cachedLibraryReady) setCollectionLoading(true);
    setMobileNav(false);
  };

  useEffect(() => {
    if (tv) return undefined;
    const restoreNavigation = (event) => {
      const route = event.state?.mediaRoomNavigation;
      if (!route?.collectionId || sharedMode) return;
      rememberedSection.current = MEDIA_SECTIONS.has(route.section) ? route.section : 'screen';
      rememberedLibrary.current = route.libraryId || '';
      if (route.collectionId !== dataRef.current?.collectionId) {
        selectCollection(route.collectionId, { userInitiated: false });
        return;
      }
      const routeLibraryId = route.libraryId
        || dataRef.current?.libraries?.find((library) => library.type === rememberedSection.current && library.protected)?.id
        || dataRef.current?.libraries?.find((library) => library.type === rememberedSection.current)?.id;
      if (routeLibraryId && routeLibraryId !== dataRef.current?.selectedLibrary?.id) {
        void loadLibrary(routeLibraryId, { collection: route.collectionId }).catch(() => undefined);
      }
    };
    window.addEventListener('popstate', restoreNavigation);
    return () => window.removeEventListener('popstate', restoreNavigation);
  }, [sharedMode, accountScope, collections, tv]);

  useEffect(() => {
    const viewCopiedShelf = (event) => {
      const result = event.detail || {};
      if (!result.collection_id) return;
      if (result.library_id) writeLastLibrary(result.collection_id, result.library_id);
      if (sharedMode) {
        window.location.assign(appSiteUrl());
        return;
      }
      rememberedLibrary.current = result.library_id || readLastLibrary(result.collection_id);
      selectCollection(result.collection_id);
      window.setTimeout(() => document.getElementById(`shelf-${result.shelf_id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 250);
    };
    window.addEventListener('media-room:view-copied-shelf', viewCopiedShelf);
    return () => window.removeEventListener('media-room:view-copied-shelf', viewCopiedShelf);
  }, [collections, data?.collectionId, sharedMode]);

  const chooseMainWatchlist = (clubId) => {
    if (clubId) window.localStorage.setItem(MAIN_WATCHLIST_CLUB_KEY, clubId);
    else window.localStorage.removeItem(MAIN_WATCHLIST_CLUB_KEY);
    setMainWatchlistClubId(clubId);
    selectCollection(MAIN_WATCHLIST_ID);
  };

  useEffect(() => {
    const previous = previousAccountScope.current;
    previousAccountScope.current = accountScope;
    if (!previous || previous === accountScope) return;
    setMediaAdditions([]);
    setReviewAdditionId(null);
    snapshotCache.current.clear();
    mainWatchlistMemoryScope.current = null;
    sectionRequests.current.clear();
    mainWatchlistRequests.current.clear();
    sectionDetailRequests.current.clear();
    detailRequests.current.clear();
    setLibraryLoadStates({});
    setCollectionLibrariesById({});
    setRecentLibrariesByCollection({});
    if (landingApplied) {
      dataRef.current = null;
      setData(null);
      setLoading(true);
    }
  }, [accountScope]);

  useEffect(() => {
    if (!sharedMode && !landingApplied) return;
    if (openingHome && homeClubPending) {
      latestRequest.current += 1;
      return;
    }
    refresh();
  }, [collectionId, accessToken, mainWatchlistScopeKey, shareToken, publicUsername, landingApplied, openingHome && homeClubPending]);

  useEffect(() => {
    const selectedLibraryId = data?.selectedLibrary?.id;
    const selectedLibraryReady = selectedLibraryId
      ? data.loadedLibraries?.includes(selectedLibraryId)
      : data?.loadedSections?.includes(rememberedSection.current);
    if (
      tv || sharedMode
      || !landingApplied
      || !data?.collectionId
      || data.collectionId === MAIN_WATCHLIST_ID
      || !selectedLibraryReady
      || sectionRequests.current.requests.size > 0
    ) return undefined;
    const sourceCollectionId = data.collectionId;
    const scheduled = scheduleIdle(() => {
      if (
        dataRef.current?.collectionId !== sourceCollectionId
        || sectionRequests.current.requests.size > 0
        || (mainWatchlistMemoryScope.current === mainWatchlistScopeKey && snapshotCache.current.has(MAIN_WATCHLIST_ID))
      ) return;
      void fetchMainWatchlist().catch(() => undefined);
    });
    return () => cancelIdle(scheduled);
  }, [sharedMode, landingApplied, data?.collectionId, data?.selectedLibrary?.id, data?.loadedLibraries?.join('|'), data?.loadedSections?.join('|'), mainWatchlistScopeKey]);

  useEffect(() => {
    const flushWhenHidden = () => {
      if (document.visibilityState === 'hidden') flushPendingLovesRef.current();
    };
    document.addEventListener('visibilitychange', flushWhenHidden);
    return () => {
      document.removeEventListener('visibilitychange', flushWhenHidden);
      flushPendingLovesRef.current();
    };
  }, [accessToken]);

  useEffect(() => {
    if (sharedMode) {
      setCollections([]);
      setCollectionsReadyFor('shared');
      setCollectionsLoading(false);
      return undefined;
    }
    let cancelled = false;
    const requestedAccountScope = accountScope;
    setCollectionsLoading(true);
    setCollectionsReadyFor(null);
    loadPublicCollections({ fresh: true, accessToken })
      .then((nextCollections) => {
        if (cancelled) return;
        setCollections(nextCollections);
        if (!nextCollections.length) setLandingApplied(true);
        if (data?.collectionId && data.collectionId !== MAIN_WATCHLIST_ID && !nextCollections.some((collection) => collection.id === data.collectionId)) {
          const kit = nextCollections.find((collection) => collection.slug === 'kits-collection');
          if (kit) selectCollection(kit.id, { userInitiated: false });
        }
      })
      .catch(() => {
        if (cancelled) return;
        setCollections([]);
        setLandingApplied(true);
      })
      .finally(() => {
        if (cancelled) return;
        setCollectionsReadyFor(requestedAccountScope);
        setCollectionsLoading(false);
      });
    return () => { cancelled = true; };
  }, [accessToken, accountScope, sharedMode]);

  useEffect(() => {
    if (sharedMode) return;
    if (!accessToken || !account?.profile?.approved_at || account.profile.deactivated_at) { setOwnCollection(null); return; }
    setOwnCollection(collections.find((collection) => collection.owner_id === account.profile.id) || null);
  }, [collections, accessToken, account?.profile?.id, account?.profile?.approved_at, account?.profile?.deactivated_at, sharedMode]);

  useEffect(() => {
    if (!sharedMode || !accessToken || !account?.profile?.approved_at || account.profile.deactivated_at) return;
    loadPublicCollections({ fresh: true, accessToken })
      .then((visible) => setOwnCollection(visible.find((collection) => collection.owner_id === account.profile.id) || null))
      .catch(() => setOwnCollection(null));
  }, [sharedMode, accessToken, account?.profile?.id, account?.profile?.approved_at, account?.profile?.deactivated_at]);

  useEffect(() => {
    if (account?.profile?.role !== 'admin' || !accessToken) {
      setAdminClubs([]);
      setAdminClubsLoading(false);
      setAdminClubsReadyFor(account?.profile?.id || 'public');
      return;
    }
    const profileId = account.profile.id;
    setAdminClubsLoading(true);
    setAdminClubsReadyFor(null);
    listClubs(accessToken).then((clubs) => {
      setAdminClubs(clubs || []);
      if (adminMainClubId && !(clubs || []).some((club) => club.id === adminMainClubId)) {
        window.localStorage.removeItem(ADMIN_MAIN_CLUB_KEY);
        setAdminMainClubId('');
      }
    }).catch(() => setAdminClubs([])).finally(() => {
      setAdminClubsLoading(false);
      setAdminClubsReadyFor(profileId);
    });
  }, [accessToken, account?.profile?.id, account?.profile?.role]);

  const refreshUserHub = async () => {
    if (!accessToken || !account?.profile?.approved_at || account.profile.deactivated_at) {
      setUserHub(null);
      return null;
    }
    const watchlistRequests = readHomeSection('list_watchlist_requests', canonicalIdentityPreview ? { identity_preview: true } : {}, accessToken, (signal) => loadWatchlistRequests(accessToken, signal, canonicalIdentityPreview)).catch(() => []);
    try {
      const nextHub = await readHomeSection('list_user_hub', {}, accessToken, (signal) => loadUserHub(accessToken, signal));
      if (currentHub.current.token !== accessToken) return null;
      const sameSession = currentHub.current.readyFor === accessToken;
      setUserHub((old) => ({ ...nextHub, watchlist_requests: sameSession ? old?.watchlist_requests : undefined }));
      setUserHubReadyFor(accessToken);
      const requests = await watchlistRequests;
      if (currentHub.current.token !== accessToken) return null;
      setUserHub((old) => old ? { ...old, watchlist_requests: requests } : old);
      return { ...nextHub, watchlist_requests: requests };
    } catch (error) {
      if (currentHub.current.token === accessToken && currentHub.current.readyFor !== accessToken) {
        setUserHub(null);
        setUserHubReadyFor(accessToken);
      }
      throw error;
    }
  };

  const acknowledgeCollaborationInvite = async (notification) => {
    if (!notification?.id || !accessToken) return;
    setCollaborationInvitePopup((current) => current?.id === notification.id ? null : current);
    setUserHub((current) => current ? {
      ...current,
      shelf_collaboration_notifications: (current.shelf_collaboration_notifications || []).map((entry) => entry.id === notification.id
        ? { ...entry, popup_acknowledged_at: entry.popup_acknowledged_at || new Date().toISOString() }
        : entry),
      notification_count: notification.popup_acknowledged_at ? current.notification_count : Math.max(0, current.notification_count - 1),
    } : current);
    try {
      await acknowledgeShelfCollaboration(accessToken, notification.id);
    } catch {
      await refreshUserHub().catch(() => null);
      setToast('The collaboration notice could not be acknowledged.');
    }
  };

  const openCollaborativeShelf = async (notification) => {
    if (!notification?.collection_id || !notification?.shelf_id) return;
    await acknowledgeCollaborationInvite(notification);
    setAccountOpen(false);
    setUsersOpen(false);
    if (notification.library_id) writeLastLibrary(notification.collection_id, notification.library_id);
    window.dispatchEvent(new CustomEvent('media-room:view-copied-shelf', { detail: {
      collection_id: notification.collection_id,
      library_id: notification.library_id,
      shelf_id: notification.shelf_id,
    } }));
  };

  async function openPendingWatchlistRequest(request, { fromList = false } = {}) {
    if (!request?.media_item_id || !accessToken) return false;
    const openVersion = ++pendingRequestOpenVersion.current;
    setUsersOpen(false);
    setWatchlistRequestListOpen(false);
    requestReturnToList.current = fromList;
    try {
      const section = request.media_type === 'book' ? 'book' : request.media_type === 'game' ? 'game' : 'screen';
      const snapshot = await loadMediaSnapshot({
        fresh: true,
        collectionId: request.collection_id,
        section,
        accessToken,
      });
      if (openVersion !== pendingRequestOpenVersion.current) return false;
      const item = snapshot?.media?.find((row) => row.database_id === request.media_item_id);
      if (!item) throw new Error('The requested item is no longer available.');
      cacheSnapshot(snapshot, request.collection_id);
      setLandingApplied(true);
      userSelectedCollection.current = true;
      dataRef.current = snapshot;
      if (snapshot?.selectedLibrary?.id && snapshot.collectionId !== MAIN_WATCHLIST_ID) {
        rememberedLibrary.current = snapshot.selectedLibrary.id;
        writeLastLibrary(snapshot.collectionId, snapshot.selectedLibrary.id);
      }
      setData(snapshot);
      setCollectionId(request.collection_id);
      rememberedSection.current = section;
      setSelectedMediaOriginShelfId(null);
      setRandomizerSelectionId(null);
      setSelectedMediaId(item.item_id);
      setPendingWatchlistRequest(request);
      return true;
    } catch (requestError) {
      if (openVersion !== pendingRequestOpenVersion.current) return false;
      requestReturnToList.current = false;
      setToast(requestError?.message || 'That watchlist request could not be opened.');
      return false;
    }
  }

  useEffect(() => {
    if (!accessToken || !account?.profile?.approved_at || account.profile.deactivated_at) { setUserHub(null); return undefined; }
    refreshUserHub().catch(() => null);
    const timer = window.setInterval(() => refreshUserHub().catch(() => null), 45_000);
    return () => window.clearInterval(timer);
  }, [accessToken, account?.profile?.approved_at, account?.profile?.deactivated_at]);

  useEffect(() => {
    const profileId = account?.profile?.id;
    const requests = userHub?.watchlist_requests || [];
    if (tv || !profileId || !userHub?.watchlist_requests || requestLoginHandled.current === profileId) return;
    requestLoginHandled.current = profileId;
    if (requests.length === 1) void openPendingWatchlistRequest(requests[0]);
    else if (requests.length > 1) setWatchlistRequestListOpen(true);
  }, [account?.profile?.id, userHub]);

  useEffect(() => {
    const profileId = account?.profile?.id;
    const notifications = userHub?.shelf_collaboration_notifications || [];
    if (tv || !profileId || !userHub || collaborationLoginHandled.current === profileId) return;
    collaborationLoginHandled.current = profileId;
    const nextInvitation = notifications.find((notification) => !notification.popup_acknowledged_at);
    if (nextInvitation) setCollaborationInvitePopup(nextInvitation);
  }, [account?.profile?.id, userHub]);

  useEffect(() => {
    if (!account?.profile?.id || homeClubPending) return;
    const defaultClubId = selectedMainWatchlistClub?.id || '';
    if (defaultClubId === mainWatchlistClubId) return;
    if (defaultClubId) window.localStorage.setItem(MAIN_WATCHLIST_CLUB_KEY, defaultClubId);
    else window.localStorage.removeItem(MAIN_WATCHLIST_CLUB_KEY);
    setMainWatchlistClubId(defaultClubId);
  }, [account?.profile?.id, homeClubPending, selectedMainWatchlistClub, mainWatchlistClubId]);

  useEffect(() => {
    if (viewAsAdmin || account?.profile?.role !== 'admin' || !data?.collectionId || data.collectionId === MAIN_WATCHLIST_ID) return;
    if (displayedCollections.some((collection) => collection.id === data.collectionId)) return;
    const kit = displayedCollections.find((collection) => collection.slug === 'kits-collection');
    if (kit) selectCollection(kit.id, { userInitiated: false });
  }, [viewAsAdmin, adminClubs, collections, data?.collectionId]);

  useEffect(() => {
    const visibilityPending = account?.profile?.role === 'admin' && adminClubsReadyFor !== account.profile.id;
    const collectionsPending = collectionsReadyFor !== accountScope;
    if (authLoading || collectionsPending || !collections.length || visibilityPending || landingApplied || userSelectedCollection.current) return;
    const canRestore = Boolean(account?.profile?.id && account.profile.approved_at && !account.profile.deactivated_at);
    const remembered = tv ? readLastPage(`tv:${accountScope}`) : canRestore ? readLastPage(account.profile.id) : null;
    const rememberedCollectionIsVisible = remembered?.collectionId === MAIN_WATCHLIST_ID
      || displayedCollections.some((collection) => collection.id === remembered?.collectionId);
    const landingCollection = canRestore
      ? collections.find((collection) => collection.owner_id === account.profile.id)
      : collections.find((collection) => collection.slug === 'kits-collection');
    const landingCollectionId = rememberedCollectionIsVisible ? remembered.collectionId : landingCollection?.id;
    if (!landingCollectionId) return;
    rememberedSection.current = rememberedCollectionIsVisible ? remembered.section : 'screen';
    setLandingApplied(true);
    selectCollection(landingCollectionId, { userInitiated: false, historyMode: 'replace' });
  }, [account, accountScope, authLoading, collections, collectionsReadyFor, adminClubsReadyFor, landingApplied, viewAsAdmin, adminClubs]);

  useEffect(() => {
    let cancelled = false;
    loadAuthenticatedAccount()
      .then((nextAccount) => {
        if (!cancelled) setAccount(nextAccount);
      })
      .finally(() => {
        if (!cancelled) setAuthLoading(false);
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (tv) return undefined;
    const onKeyDown = (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        openGlobalSearch();
      }
      if (event.key === 'Escape') {
        setSearchOpen(false);
        drawerSequenceVersion.current += 1;
        setRandomizerSelectionId(null);
        setSelectedMediaId(null);
        setSelectedMediaOriginShelfId(null);
        setLogItem(null);
        setMobileNav(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [accessToken, sharedMode, tv]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(''), 2800);
    return () => clearTimeout(timer);
  }, [toast]);

  const selectedOriginalMedia = data?.media?.find((item) => item.item_id === selectedMediaId);
  const clubDrawerItem = clubHome && clubDrawer?.token === accessToken && clubDrawer.clubId === clubHome.id
    && clubHome[clubDrawer.feature] && clubDrawer.media.id === selectedMediaId ? clubMediaItem(clubDrawer.media) : null;
  const selectedSeasonalMedia = selectedOriginalMedia ? null
    : viewData?.media?.find((item) => item.item_id === selectedMediaId) || clubDrawerItem;
  const loadedSeasonalDetails = seasonalDetails?.key === accessToken ? seasonalDetails?.details : null;
  const showSeasonalNote = Boolean(notesAvailable && (
    (ownCollection && selectedSeasonalMedia?.collection_id === ownCollection.id)
    || (clubDrawerItem && clubDrawer.activityType === 'note_added')
  ));
  const { notes: seasonalNote, notes_spoiler: seasonalSpoiler, ...seasonalItemDetails } = loadedSeasonalDetails || {};
  const selectedMedia = selectedOriginalMedia || (selectedSeasonalMedia && seasonalItemDetails.id === selectedSeasonalMedia.database_id
    ? { ...selectedSeasonalMedia, ...seasonalItemDetails, ...(showSeasonalNote ? { notes: seasonalNote, notes_spoiler: seasonalSpoiler } : {}) }
    : selectedSeasonalMedia);
  const openMediaDrawer = (itemId, originShelfId = null, sequence = null, randomizerSelected = false) => {
    setClubDrawer(null);
    const version = ++drawerSequenceVersion.current;
    setLogItem(null);
    setUnavailableDetailId(null);
    setRandomizerSelectionId(randomizerSelected ? itemId : null);
    setSelectedMediaOriginShelfId(originShelfId);
    if (!sequence?.length) {
      setSelectedMediaId(itemId);
      return;
    }
    void playDrawerSequence(sequence, (item) => {
      if (drawerSequenceVersion.current === version) setSelectedMediaId(item.item_id);
    });
  };
  const openClubMedia = (media, feature, activityType) => {
    openMediaDrawer(media.id);
    setClubDrawer({ clubId: clubHome.id, token: accessToken, media, feature, activityType });
  };
  const selectedMediaNeedsDetails = Boolean(selectedMedia?.database_id && !selectedMedia.details_loaded && data?.storage === 'supabase');
  useEffect(() => {
    if (!selectedMediaNeedsDetails) return;
    const mediaItemId = selectedMedia.database_id;
    let active = true;
    let request = detailRequests.current.get(mediaItemId);
    if (!request) {
      request = (canonicalTitlesPreview || canonicalIdentityPreview) ? loadMediaDetails({ mediaItemId, accessToken, cataloguePreview: canonicalTitlesPreview, identityPreview: canonicalIdentityPreview }) : loadMediaDetails({ mediaItemId, accessToken });
      detailRequests.current.set(mediaItemId, request);
    }
    request.then((details) => {
      if (!details) {
        if (active) setUnavailableDetailId(mediaItemId);
        return;
      }
      if (selectedSeasonalMedia) {
        if (active) setSeasonalDetails({ key: accessToken, details });
        return;
      }
      const applyDetails = (snapshot) => snapshot?.media?.some((item) => item.database_id === mediaItemId)
        ? { ...snapshot, media: snapshot.media.map((item) => item.database_id === mediaItemId ? { ...item, ...details } : item) }
        : snapshot;
      const next = applyDetails(dataRef.current);
      dataRef.current = next;
      setData(next);
      for (const [key, snapshot] of snapshotCache.current) snapshotCache.current.set(key, applyDetails(snapshot));
    }).catch(() => {
      if (active) setUnavailableDetailId(mediaItemId);
      setToast('Full item details could not be loaded.');
    }).finally(() => {
      if (detailRequests.current.get(mediaItemId) === request) detailRequests.current.delete(mediaItemId);
    });
    return () => { active = false; };
  }, [selectedMedia?.database_id, Boolean(selectedSeasonalMedia), selectedMediaNeedsDetails, accessToken, canonicalTitlesPreview, canonicalIdentityPreview]);

  useEffect(() => {
    if (lastCanonicalPreviewRef.current === canonicalTitlesPreview && lastIdentityPreviewRef.current === canonicalIdentityPreview) return;
    lastCanonicalPreviewRef.current = canonicalTitlesPreview;
    lastIdentityPreviewRef.current = canonicalIdentityPreview;
    void clearSnapshotCaches({ persistent: true })?.then(() => {
      if (dataRef.current?.storage === 'supabase' && !sharedMode) {
        return refresh({ fresh: true, targetCollectionId: dataRef.current.collectionId });
      }
      return undefined;
    });
  }, [canonicalTitlesPreview, canonicalIdentityPreview]);

  const selectedActionClubId = data?.mainWatchlist && selectedMainWatchlistClub
    && selectedMainWatchlistClub.owner_id === account?.profile?.id
    ? selectedMainWatchlistClub.id
    : null;
  useEffect(() => {
    if (tv || !selectedMedia?.database_id || !accessToken || sharedMode || pendingWatchlistRequest) {
      setWatchlistRequestActions(null);
      return undefined;
    }
    let cancelled = false;
    const loadActions = () => loadWatchlistRequestActions(accessToken, selectedMedia.database_id, selectedActionClubId, canonicalIdentityPreview)
      .then((actions) => { if (!cancelled) setWatchlistRequestActions(actions || null); })
      .catch(() => { if (!cancelled) setWatchlistRequestActions(null); });
    void loadActions();
    const timer = window.setInterval(loadActions, 45_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [selectedMedia?.database_id, accessToken, selectedActionClubId, pendingWatchlistRequest, sharedMode]);

  const reloadSelectedRequestActions = async () => {
    if (!selectedMedia?.database_id || !accessToken || pendingWatchlistRequest) return;
    const actions = await loadWatchlistRequestActions(accessToken, selectedMedia.database_id, selectedActionClubId, canonicalIdentityPreview);
    setWatchlistRequestActions(actions || null);
  };

  const createStampRemovalRequests = async () => {
    if (!selectedMedia?.database_id || watchlistRequestBusy) return;
    setWatchlistRequestBusy(true);
    try {
      const result = await requestPriorityStampRemoval(accessToken, selectedMedia.database_id, selectedActionClubId, canonicalIdentityPreview);
      snapshotCache.current.delete(MAIN_WATCHLIST_ID);
      setToast(result?.message || 'Priority stamp removal requested.');
      await Promise.allSettled([
        reloadSelectedRequestActions(),
        refresh({ fresh: true, targetCollectionId: data.collectionId }),
      ]);
    } catch (requestError) {
      setToast(requestError?.message || 'Priority stamp removal requests could not be sent.');
    } finally {
      setWatchlistRequestBusy(false);
    }
  };

  const createMoveRequest = async (option) => {
    if (!selectedMedia?.database_id || !option || watchlistRequestBusy) return;
    setWatchlistRequestBusy(true);
    try {
      await requestWatchedItemMove(accessToken, option.club_id, selectedMedia.database_id, option.source_shelf_id);
      setToast(`Asked ${option.target_name} to move this watched item out of ${option.source_shelf_name}.`);
      await reloadSelectedRequestActions().catch(() => null);
    } catch (requestError) {
      setToast(requestError?.message || 'The watched-item move request could not be sent.');
    } finally {
      setWatchlistRequestBusy(false);
    }
  };

  const answerPendingWatchlistRequest = async (response, destinationShelfId = null) => {
    if (!pendingWatchlistRequest || watchlistRequestBusy) return;
    setWatchlistRequestBusy(true);
    try {
      const result = await respondWatchlistRequest(
        accessToken,
        pendingWatchlistRequest.id,
        response,
        destinationShelfId,
        canonicalIdentityPreview,
      );
      if (result?.status !== 'pending') {
        setUserHub((current) => current ? {
          ...current,
          watchlist_requests: (current.watchlist_requests || []).filter((request) => request.id !== pendingWatchlistRequest.id),
        } : current);
      }
      setPendingWatchlistRequest(null);
      snapshotCache.current.delete(MAIN_WATCHLIST_ID);
      if (result?.status === 'pending') setToast('Request kept for later.');
      else if (response === 'clear_stamp') setToast('Priority stamp cleared.');
      else if (response === 'keep_stamp') setToast('Priority stamp kept.');
      else if (response === 'move_to_shelf') setToast('Item moved to the selected shelf.');
      else setToast('Item kept in the watchlist.');
      await Promise.allSettled([
        refreshUserHub(),
        response === 'not_now' ? Promise.resolve() : refresh({ fresh: true, targetCollectionId: data.collectionId }),
      ]);
    } catch (requestError) {
      setToast(requestError?.message || 'The request could not be updated. No changes were made.');
      throw requestError;
    } finally {
      setWatchlistRequestBusy(false);
    }
  };

  const closeSelectedMedia = () => {
    drawerSequenceVersion.current += 1;
    setLogItem(null);
    setRandomizerSelectionId(null);
    setSelectedMediaId(null);
    setSelectedMediaOriginShelfId(null);
    setPendingWatchlistRequest(null);
    if (requestReturnToList.current && (userHub?.watchlist_requests || []).length) {
      requestReturnToList.current = false;
      setWatchlistRequestListOpen(true);
    }
  };
  const pendingWatchlistRequests = userHub?.watchlist_requests || [];

  const initialLoading = loading || authLoading || collectionsLoading || (!landingApplied && collections.length > 0);
  if (initialLoading) {
    return <InitialLoadingScreen />;
  }

  if (!data) {
    return (
      <div className={cls('loading-screen', sharedMode && 'shared-unavailable')}>
        {sharedMode && <><div className="brand-mark"><Link2 /></div><span className="eyebrow">SHARED COLLECTION</span><h1>Link unavailable</h1></>}
        <p>{sharedMode ? 'This collection address is invalid, unavailable, Closed, disabled, deleted, or has been replaced.' : (error || 'The public media collection could not be opened.')}</p>
        <Button autoFocus={tv && shouldAutoFocusTextField()} onClick={() => refresh({ fresh: true })}>Try again</Button>
      </div>
    );
  }

  const selectedMediaCollectionId = selectedMedia?.collection_id || (!data.mainWatchlist ? data.collectionId : null);
  const selectedSourceCollection = collections.find((collection) => collection.id === selectedMediaCollectionId);
  const selectedSourceCollectionTitle = selectedSourceCollection?.title || (!data.mainWatchlist ? data.collectionTitle : "Member's Collection");
  const canImportSelectedMedia = Boolean(
    selectedMedia
    && !selectedMedia.deleted_at
    && ownCollection
    && selectedMediaCollectionId
    && selectedMediaCollectionId !== ownCollection.id
    && account?.profile?.approved_at
    && !account.profile.deactivated_at,
  );
  const loadImportDestination = async (draftKey, destinationCollectionId, destinationSection, sourceMediaItemId) => {
    const updateDraft = (changes) => setImportDraft((current) => current?.key === draftKey ? { ...current, ...changes } : current);
    updateDraft({ shelvesLoading: true, shelvesError: '', inspectionLoading: Boolean(canonicalTitlesAvailable && sourceMediaItemId) });
    try {
      const [librariesRaw, inspection] = await Promise.all([
        loadCollectionLibraries({ collectionId: destinationCollectionId, fresh: true, accessToken }),
        canonicalTitlesAvailable && sourceMediaItemId
          ? inspectImportSource(accessToken, sourceMediaItemId, { shareToken: shareToken || null, cataloguePreview: canonicalTitlesPreview }).catch(() => null)
          : Promise.resolve(null),
      ]);
      const libraries = sortLibraries(librariesRaw)
        .filter((library) => library.type === destinationSection && !library.deleted_at);
      const shelves = await loadCompatibleShelves(destinationCollectionId, libraries.map((library) => library.id), accessToken);
      updateDraft({ libraries, shelves, importInspection: inspection, shelvesLoading: false, inspectionLoading: false });
    } catch {
      updateDraft({ shelvesLoading: false, inspectionLoading: false, shelvesError: 'Your shelves could not be loaded.' });
    }
  };
  const beginMediaImport = () => {
    if (!canImportSelectedMedia) return;
    const draftKey = `${selectedMedia.database_id}-${Date.now()}`;
    const destinationSection = mediaSection(selectedMedia);
    setImportDraft({
      key: draftKey,
      item: selectedMedia,
      destinationCollectionId: ownCollection.id,
      destinationSection,
      libraries: [],
      shelves: [],
      importInspection: null,
      inspectionLoading: canonicalTitlesAvailable,
      sourceCollectionTitle: selectedSourceCollectionTitle,
      shelvesLoading: true,
      shelvesError: '',
    });
    setRandomizerSelectionId(null);
    setSelectedMediaId(null);
    void loadImportDestination(draftKey, ownCollection.id, destinationSection, selectedMedia.database_id);
  };
  const saveImportedMedia = async (item, shelfIds, _priorityWatch, draftMeta) => {
    const draft = importDraft;
    const destinationCollectionId = draft.destinationCollectionId;
    const destinationLibraryId = draft.shelves.find((shelf) => shelf.shelf_id === shelfIds[0])?.library_id;
    if (!destinationLibraryId) throw new Error('Choose a shelf in a compatible library.');
    const temporaryId = `import-${Date.now()}`;
    const temporaryItem = {
      ...item,
      item_id: temporaryId,
      database_id: temporaryId,
      collection_id: destinationCollectionId,
      library_id: destinationLibraryId,
      lists: shelfIds,
      list_positions: Object.fromEntries(shelfIds.map((id) => [id, shelfInsertionPosition(draft.shelves.find((shelf) => shelf.shelf_id === id), itemPlacement)])),
      interests: [],
      likes: draft.item.likes || [],
      priorities: draft.item.priorities || [],
      optimistic: true,
      created_at: new Date().toISOString(),
    };
    const updateDestination = (updateMedia) => {
      const isCurrent = dataRef.current?.collectionId === destinationCollectionId;
      const current = isCurrent ? dataRef.current : snapshotCache.current.get(destinationCollectionId);
      if (!current) return;
      const next = { ...current, media: updateMedia(current.media) };
      if (isCurrent) {
        dataRef.current = next;
        setData(next);
      }
      cacheSnapshot(next, destinationCollectionId);
    };
    updateDestination((media) => [...media, temporaryItem]);
    setImportDraft(null);
    setToast(`Importing ${cleanImportedMediaTitle(item.title)}…`);
    let created;
    try {
      if (canonicalTitlesAvailable && draft.importInspection) {
        const metadataSource = draftMeta?.importMetadataSource || (draft.importInspection.has_canonical_defaults ? 'canonical_default' : 'source_snapshot');
        const existingVersionAction = draftMeta?.importVersionAction || 'keep_existing';
        const requestItemId = crypto.randomUUID();
        const overrides = buildImportOverrides(item, draft.item, draft.importInspection, {
          metadataSource, existingVersionAction,
        });
        created = await importMediaToShelves(accessToken, {
          sourceMediaItemId: draft.item.database_id,
          destinationCollectionId,
          destinationLibraryId,
          shelfIds,
          metadataSource,
          existingVersionAction,
          overrides,
          shareToken: shareToken || null,
          placementPreview,
          cataloguePreview: canonicalTitlesPreview,
          requestItemId,
        });
      } else {
        created = await createMediaOnShelves(accessToken, { ...item, collection_id: destinationCollectionId, library_id: destinationLibraryId }, shelfIds, placementPreview);
      }
    } catch {
      updateDestination((media) => media.filter((row) => row.database_id !== temporaryId));
      setToast('The item could not be imported.');
      return;
    }

    const confirmedItem = { ...temporaryItem, ...created, item_id: created.legacy_id || created.id, database_id: created.id, optimistic: false };
    updateDestination((media) => [
      ...media.filter((row) => row.database_id !== temporaryId && row.database_id !== created.id), confirmedItem,
    ]);
    snapshotCache.current.delete(MAIN_WATCHLIST_ID);
    const affectedLibraries = collectInvalidatedLibraryIds(
      dataRef.current?.collectionId === destinationCollectionId ? dataRef.current : snapshotCache.current.get(destinationCollectionId),
      [...draft.libraries.map((library) => library.id), ...(created.affected_library_ids || [])],
      created.affected_item_ids,
      destinationLibraryId,
    );
    await Promise.all(affectedLibraries.map((libraryId) => invalidateLibrary(libraryId, destinationCollectionId)));
    setToast(`${cleanImportedMediaTitle(item.title)} imported to your collection.`);
    void loadLibrary(destinationLibraryId, { collection: destinationCollectionId, fresh: true, select: false }).catch(() => null);
  };
  const canEditCollection = Boolean(
    !sharedMode
    &&
    account?.profile?.approved_at
    && !account.profile.deactivated_at
    && data.ownerId
    && account.profile.id === data.ownerId,
  );
  const selectedContributionShelf = (data.mediaShelves || []).find((shelf) => shelf.shelf_id === selectedMedia?.contributedShelfId);
  const canEditSelectedMedia = Boolean(
    canEditCollection
    || (selectedMedia?.contributorId === account?.profile?.id
      && selectedMedia?.lists?.includes(selectedMedia.contributedShelfId)
      && (selectedContributionShelf?.canCollaborate || collaborativeShelfIds.has(selectedMedia.contributedShelfId))),
  );
  const isAdminAccount = account?.profile?.role === 'admin';
  const isAdmin = isAdminAccount && viewAsAdmin && !sharedMode;
  const canReact = Boolean(!sharedMode && account?.profile?.approved_at && !account.profile.deactivated_at);
  const canOpenLogItem = Boolean(
    !tv && activityAvailable && canReact && data.storage === 'supabase' && ownCollection?.id === selectedMediaCollectionId
    && selectedMedia?.database_id && !selectedMedia.deleted_at && mediaActivityActions(selectedMedia.type).length,
  );
  const logSourceShelf = canOpenLogItem ? mediaActivityOriginShelf(
    selectedMedia, data.mediaShelves, selectedMediaOriginShelfId, selectedMediaCollectionId, data.mainWatchlist,
  ) : null;
  const logVisible = canOpenLogItem && logItem?.itemId === selectedMedia.database_id && logItem?.accountId === accountScope;
  const logCategory = canOpenLogItem ? mediaSection(selectedMedia) : null;

  const loadLogLibraries = async (draft) => {
    setLogItem((current) => current?.key === draft.key ? { ...current, librariesLoading: true } : current);
    try {
      const libraries = sortLibraries(await loadCollectionLibraries({ collectionId: selectedMediaCollectionId, fresh: true, accessToken }))
        .filter((library) => library.type === logCategory && !library.deleted_at);
      setLogItem((current) => current?.key === draft.key ? { ...current, libraries, librariesLoading: false } : current);
    } catch {
      setLogItem((current) => current?.key === draft.key ? { ...current, librariesLoading: false } : current);
    }
  };
  const openLogItem = (fromConfirmation = false) => {
    if (!canOpenLogItem) return;
    const draft = {
      key: crypto.randomUUID(), itemId: selectedMedia.database_id, accountId: accountScope, fromConfirmation,
      libraries: data.collectionId === selectedMediaCollectionId
        ? sortLibraries(active(data.libraries).filter((library) => library.type === logCategory)) : [],
      librariesLoading: true,
    };
    setLogItem(draft);
    void loadLogLibraries(draft);
  };
  const loadLogShelves = (libraryId, options) => loadCompatibleShelves(selectedMediaCollectionId, [libraryId], accessToken, options);
  const loadLogActivity = async () => {
    const result = await supabaseRpc('get_media_activity', {
      target_media_item_id: selectedMedia.database_id, device_preview: activityPreview,
      ...(canonicalIdentityPreview ? { identity_preview: true } : {}),
    }, { accessToken, fresh: true });
    if (!result?.destination) return result;
    const { id, library_id: libraryId } = result.destination;
    const [shelf] = await loadLogShelves(libraryId, { shelfId: id }).catch(() => []);
    return { ...result, destination: { ...result.destination, ...shelf } };
  };
  const createLoggedShelf = async (libraryId, values) => {
    const library = logItem.libraries.find((entry) => entry.id === libraryId);
    if (!activityCanRecord || !library) throw new Error('Choose an available library.');
    const shelves = await loadLogShelves(libraryId);
    const [shelf] = await createShelfInLibrary(accessToken, selectedMediaCollectionId, library, values, shelves.at(-1)?.position);
    if (!shelf?.id) throw new Error('The shelf was not created.');
    const current = dataRef.current;
    invalidateLibrary(libraryId, selectedMediaCollectionId);
    if (current?.selectedLibrary?.id === libraryId && current.collectionId === selectedMediaCollectionId) {
      void loadLibrary(libraryId, { collection: selectedMediaCollectionId, fresh: true, select: false }).catch(() => undefined);
    }
    return { ...shelf, datedItems: Boolean(shelf.is_dated), dateOrder: shelf.date_order };
  };
  const assignLoggedShelf = (shelfId) => supabaseRpc('save_media_activity_destination', {
    category: logCategory, target_shelf_id: shelfId, device_preview: activityPreview,
  }, { accessToken });
  const offerWatchlistRemoval = async (itemId, destinationId, removedShelfId, requestId, collectionId) => {
    if (!destinationId || watchlistPromptedRequests.current.has(requestId)) return;
    watchlistPromptedRequests.current.add(requestId);
    let candidate;
    try {
      candidate = await supabaseRpc('logging_watchlist_candidate', {
        target_item_id: itemId, destination_shelf_id: destinationId, removed_shelf_id: removedShelfId || null,
      }, { accessToken, fresh: true });
    } catch {
      setToast('Item logged. Your Watchlist could not be checked.');
      return;
    }
    if (!candidate || mediaAddSession.current !== accessToken) return;
    setConfirmation({
      title: 'Remove from ' + candidate.shelf_name + '?',
      message: 'This title has been logged. Would you like to remove it from ' + candidate.shelf_name + '?',
      confirmLabel: 'Remove from ' + candidate.shelf_name,
      cancelLabel: 'Keep in ' + candidate.shelf_name,
      optimistic: true,
      onConfirm: async () => {
        try {
          const removed = await supabaseRpc('remove_logged_watchlist_membership', {
            target_item_id: itemId, destination_shelf_id: destinationId,
            watchlist_item_id: candidate.item_id, watchlist_shelf_id: candidate.shelf_id,
          }, { accessToken });
          if (!removed) {
            setToast('Item logged. The Watchlist membership changed, so nothing was removed.');
            return;
          }
          void invalidateLibrary(candidate.library_id, collectionId).catch(() => undefined);
          snapshotCache.current.delete(MAIN_WATCHLIST_ID);
          void deleteCachedSection({ accountScope, collectionId: MAIN_WATCHLIST_ID, section: 'screen', scope: mainWatchlistCacheScope });
          void loadLibrary(candidate.library_id, { collection: collectionId, fresh: true, select: false }).catch(() => undefined);
          setToast('Item logged and removed from ' + candidate.shelf_name + '.');
        } catch {
          setToast('Item logged. Removal from ' + candidate.shelf_name + ' failed.');
        }
      },
    });
  };
  const saveLogItem = async ({ activity, date, removeShelfId, destinationShelfId, requestId }) => {
    const result = await supabaseRpc('log_media_item', {
      target_media_item_id: selectedMedia.database_id,
      activity_type: activity,
      occurred_on: date,
      request_id: requestId,
      remove_from_shelf_id: removeShelfId,
      add_to_shelf_id: destinationShelfId,
      device_preview: activityPreview,
      placement_preview: placementPreview,
      ...(canonicalIdentityPreview ? { identity_preview: true } : {}),
    }, { accessToken });

    setToast('Item logged.');
    snapshotCache.current.delete(MAIN_WATCHLIST_ID);
    const current = dataRef.current;
    const libraryIds = unique([
      selectedMedia.library_id,
      result?.destination_library_id,
      ...(result?.affected_library_ids || []),
    ]);
    const visibleLibraries = new Set([current?.selectedLibrary?.id, ...(current?.loadedLibraries || [])]);
    for (const libraryId of libraryIds) invalidateLibrary(libraryId, selectedMediaCollectionId);
    void deleteCachedSection({ accountScope, collectionId: MAIN_WATCHLIST_ID, section: 'screen', scope: mainWatchlistCacheScope });
    if (current?.mainWatchlist) void refresh({ fresh: true, targetCollectionId: MAIN_WATCHLIST_ID });
    else if (current?.collectionId === selectedMediaCollectionId) {
      const reloads = libraryIds.filter((id) => visibleLibraries.has(id))
        .map((id) => loadLibrary(id, { collection: selectedMediaCollectionId, fresh: true, select: false }));
      void Promise.all(reloads).catch(() => setToast('Item logged. Refresh to see the latest shelf changes.'));
    }
    void offerWatchlistRemoval(selectedMedia.database_id, destinationShelfId, removeShelfId, requestId, selectedMediaCollectionId);
    return result;
  };
  const confirmDeleteSelectedMedia = () => setConfirmation({
    title: 'Move item to Bin?',
    message: `${cleanImportedMediaTitle(selectedMedia.title)} can be restored later from the Bin.`,
    confirmLabel: 'Move to Bin', tone: 'danger', optimistic: true,
    logInsteadItemId: selectedMedia.database_id,
    onConfirm: async () => {
      const previousData = data;
      const deletedAt = new Date().toISOString();
      const optimisticData = { ...data, media: data.media.map((item) => item.database_id === selectedMedia.database_id ? { ...item, deleted_at: deletedAt } : item) };
      setData(optimisticData);
      cacheSnapshot(optimisticData, data.collectionId);
      setRandomizerSelectionId(null);
      setSelectedMediaId(null);
      try {
        await setMediaDeleted(accessToken, selectedMedia.database_id, true);
        snapshotCache.current.delete(MAIN_WATCHLIST_ID);
        await refreshUserHub().catch(() => null);
        setToast(successfulBinToast(selectedMedia));
      } catch (error) {
        setData((currentData) => currentData?.collectionId === previousData.collectionId ? previousData : currentData);
        cacheSnapshot(previousData, previousData.collectionId);
        setToast('The item could not be moved to Bin.');
        throw error;
      }
    },
  });
  const canShareCollection = Boolean(account?.profile?.approved_at && !account.profile.deactivated_at && ownCollection);
  const triggerFightClubEasterEgg = (item) => {
    fightClubSequence.current?.trigger({
      item,
      storage: window.localStorage,
      userId: account?.profile?.id,
      bypassCooldown: isAdmin,
    });
  };
  const updateStarRatingSnapshots = (targetCollectionId, workKey, ratingForItem, persist = false, canonicalTitleId = null, options = null) => {
    const isCurrent = dataRef.current?.collectionId === targetCollectionId;
    const current = isCurrent ? dataRef.current : snapshotCache.current.get(targetCollectionId);
    const next = applyMatchingStarRating(current, targetCollectionId, workKey, ratingForItem, canonicalTitleId, options);
    if (!next) return;
    if (isCurrent) {
      dataRef.current = next;
      setData(next);
    }
    if (persist) cacheSnapshot(next, targetCollectionId);
  };
  const invalidateStarRatingCaches = (collection, item) => {
    snapshotCache.current.delete(MAIN_WATCHLIST_ID);
    if (mediaSection(item) === 'screen') setHomeRefresh((current) => current + 1);
    return Promise.all([
      clearUnloadedShelfCaches(collection, mediaSection(item)),
      deleteCachedSection({ accountScope, collectionId: MAIN_WATCHLIST_ID, section: 'screen', scope: mainWatchlistCacheScope }),
    ]);
  };
  const syncCreatedStarRating = (item) => {
    const collectionId = item.collection_id;
    const collection = dataRef.current?.collectionId === collectionId ? dataRef.current : snapshotCache.current.get(collectionId);
    if (!collection) return;
    updateStarRatingSnapshots(collectionId, mediaReactionIdentity(item), () => item.star_rating, true,
      canonicalIdentityAvailable ? item.canonical_title_id : null, {
        targetItem: item,
        strictCanonical: canonicalIdentityAvailable,
        affectedItemIds: item.rating_affected_item_ids,
      });
    void invalidateStarRatingCaches(collection, item);
  };
  const savingAdditions = mediaAdditions.filter((entry) => entry.accountId === accountScope && entry.status === 'saving');
  const failedAdditions = mediaAdditions.filter((entry) => entry.accountId === accountScope && entry.status === 'failed');
  const reviewingAddition = failedAdditions.find((entry) => entry.id === reviewAdditionId);
  const dismissAddition = (id) => {
    setMediaAdditions((entries) => entries.filter((entry) => entry.id !== id));
    setReviewAdditionId((current) => current === id ? null : current);
  };
  const reviewAddition = (entry) => {
    if (!displayedCollections.some(({ id }) => id === entry.collectionId)) {
      setToast('This collection is unavailable. Your Add Item draft was kept.');
      return;
    }
    selectCollection(entry.collectionId, { libraryId: entry.libraryId });
    setReviewAdditionId(entry.id);
  };
  const saveAddedMedia = async ({ item, draft, collectionId, library, shelves, collaborativeShelfId, retryId }) => {
    const id = retryId || crypto.randomUUID();
    if (mediaAddRequests.current.has(id)) return;
    mediaAddRequests.current.add(id);
    const { shelfIds, priorityWatch } = draft;
    const itemPayload = { ...item, id, collection_id: collectionId, library_id: library.id, ...(canonicalTitlesPreview ? { catalogue_preview: true } : {}) };
    const pending = pendingAddedMedia(itemPayload, id, shelfIds, shelves, collaborativeShelfId ? 'end' : itemPlacement);
    const entry = { id, accountId: accountScope, collectionId, libraryId: library.id, draft, pending, status: 'saving' };
    setMediaAdditions((entries) => [...entries.filter((previous) => previous.id !== id), entry]);
    const pendingMessage = 'Adding ' + cleanImportedMediaTitle(item.title) + '…';
    setToast(pendingMessage);
    let created;
    try {
      created = collaborativeShelfId
        ? await createCollaborativeShelfItem(accessToken, collaborativeShelfId, itemPayload)
        : await addMediaOnShelves(accessToken, itemPayload, shelfIds, placementPreview, activityPreview);
      if (!created?.id) throw new Error('The item could not be confirmed.');
    } catch (error) {
      if (mediaAddSession.current === accessToken) {
        const message = !error?.status || error.status >= 500
          ? 'The save could not be confirmed. You can retry with the same draft.'
          : 'The item could not be added. Your draft was kept.';
        setMediaAdditions((entries) => entries.map((previous) => previous.id === id ? { ...entry, status: 'failed', message } : previous));
        setToast((current) => current === pendingMessage ? '' : current);
      }
      return;
    } finally {
      mediaAddRequests.current.delete(id);
    }
    if (mediaAddSession.current !== accessToken) return;

    const isCurrent = dataRef.current?.collectionId === collectionId;
    const snapshot = isCurrent ? dataRef.current : snapshotCache.current.get(collectionId);
    if (snapshot) {
      const next = { ...snapshot, media: reconcileAddedMedia(snapshot.media, pending, created) };
      if (isCurrent) {
        dataRef.current = next;
        setData(next);
      }
      cacheSnapshot(next, collectionId);
      const otherLibraries = collectInvalidatedLibraryIds(next, created.affected_library_ids, created.affected_item_ids, null)
        .filter((libId) => libId !== library.id);
      if (otherLibraries.length) {
        void Promise.all(otherLibraries.map((libId) => invalidateLibrary(libId, collectionId)));
      }
    }
    dismissAddition(id);
    if (!created.replayed && item.star_rating !== undefined && !collaborativeShelfId) syncCreatedStarRating(created);
    if (created.external_ids?.tmdb || item.external_ids?.tmdb) setMetadataRevision((current) => current + 1);
    snapshotCache.current.delete(MAIN_WATCHLIST_ID);
    void deleteCachedSection({ accountScope, collectionId: MAIN_WATCHLIST_ID, section: 'screen', scope: mainWatchlistCacheScope });
    if (created.activity_logged || created.replayed) activity.reload();
    if (created.activity_logged && !created.replayed) {
      void offerWatchlistRemoval(created.id, draft.loggingShelfId, null, id, collectionId);
    }
    setToast(created.replayed ? 'This item was already saved by the earlier attempt.'
      : created.activity_logged ? 'Item logged.' : library.singular + ' added.');

    // A failed follow-up must not roll back a committed item or offer to create it again.
    if (priorityWatch && account?.profile?.id) {
      try { await setMediaReaction(accessToken, created.id, 'priority', true, canonicalIdentityPreview); }
      catch {
        if (mediaAddSession.current === accessToken) setToast('Item added. Priority Watch could not be set.');
      }
    }
    if (mediaAddSession.current === accessToken) {
      void loadLibrary(library.id, { collection: collectionId, fresh: true, select: false }).catch(() => undefined);
    }
  };
  const saveStarRating = async (databaseId, starRating) => {
    const previousData = dataRef.current;
    const ratedItem = previousData?.media.find((item) => item.database_id === databaseId);
    if (!canEditCollection || !ratedItem || previousData.ownerId !== account?.profile?.id) return;
    const workKey = mediaReactionIdentity(ratedItem);
    const canonicalTitleId = canonicalIdentityAvailable ? (ratedItem.canonical_title_id || null) : null;
    const targetCollectionId = previousData.collectionId;
    const pendingKey = JSON.stringify([
      targetCollectionId,
      canonicalTitleId ? `canonical:${canonicalTitleId}` : (ratedItem.year == null ? `item:${databaseId}` : workKey),
    ]);
    if (starRatingSaves.current.has(pendingKey)) return;

    const previousRatings = new Map(previousData.media.map((item) => [item.database_id, item.star_rating ?? null]));
    const ratingOptions = { targetItem: ratedItem, strictCanonical: canonicalIdentityAvailable };
    const updateRating = (ratingForItem, persist, options = ratingOptions) => (
      updateStarRatingSnapshots(targetCollectionId, workKey, ratingForItem, persist, canonicalTitleId, options)
    );
    starRatingSaves.current.add(pendingKey);
    setPendingStarRatings(new Set(starRatingSaves.current));
    updateRating(() => starRating);
    try {
      const updated = await persistThenScheduleEasterEgg(
        () => setMediaStarRating(accessToken, databaseId, starRating, canonicalIdentityPreview),
        () => triggerFightClubEasterEgg(ratedItem),
      );
      if (Array.isArray(updated?.affected_item_ids)) {
        updateRating(
          (item) => (previousRatings.has(item.database_id) ? previousRatings.get(item.database_id) : item.star_rating),
          false,
        );
        updateRating(() => updated.star_rating, true, { affectedItemIds: updated.affected_item_ids });
      } else {
        updateRating(() => updated.star_rating, true);
      }
      await invalidateStarRatingCaches(previousData, ratedItem);
      if (Array.isArray(updated?.affected_library_ids)) {
        for (const libId of updated.affected_library_ids) {
          if (libId && libId !== previousData.selectedLibrary?.id) invalidateLibrary(libId, targetCollectionId);
        }
      }
      setToast(starRating ? `${starRating} star${starRating === 1 ? '' : 's'} saved.` : 'Star rating cleared.');
    } catch (error) {
      updateRating((item) => previousRatings.has(item.database_id)
        ? previousRatings.get(item.database_id)
        : ratedItem.star_rating ?? null, true);
      setToast('Star rating could not be saved.');
      throw error;
    } finally {
      starRatingSaves.current.delete(pendingKey);
      setPendingStarRatings(new Set(starRatingSaves.current));
    }
  };
  const isStarRatingPending = (item) => pendingStarRatings.size > 0 && (
    pendingStarRatings.has(JSON.stringify([
      data.collectionId,
      canonicalIdentityAvailable && item.canonical_title_id ? `canonical:${item.canonical_title_id}`
        : item.year == null ? `item:${item.database_id}` : mediaReactionIdentity(item),
    ]))
  );
  const saveReaction = async (item, kind, enabled) => {
    if (kind === 'like') {
      queueLove(item, enabled);
      if (enabled && matchesEasterEgg(item, 'fightClub')) {
        const saved = await flushPendingLovesRef.current();
        if (saved) triggerFightClubEasterEgg(item);
      }
      return;
    }
    const previousData = data;
    const person = { id: account.profile.id, username: account.profile.username, display_name: account.profile.display_name };
    const optimisticData = applyReactionToSnapshot(data, item, kind, enabled, person, canonicalIdentityAvailable);
    setData(optimisticData);
    replaceAccountCaches(optimisticData);
    try {
      await persistThenScheduleEasterEgg(
        () => setMediaReaction(account.session.access_token, item.database_id, kind, enabled, canonicalIdentityPreview),
        enabled ? () => triggerFightClubEasterEgg(item) : null,
      );
      await refreshUserHub().catch(() => null);
      setToast(enabled ? 'Priority Watch added.' : 'Priority Watch removed.');
    } catch (error) {
      setData((currentData) => currentData?.collectionId === previousData.collectionId ? previousData : currentData);
      replaceAccountCaches(previousData);
      setToast('Priority Watch could not be updated. Previous state restored.');
      throw error;
    }
  };
  const moveCollection = async (sourceId, targetId) => {
    if (!isAdmin || savingCollectionOrder || sourceId === targetId) return;
    const ordered = [...collections];
    const from = ordered.findIndex((collection) => collection.id === sourceId);
    const to = ordered.findIndex((collection) => collection.id === targetId);
    if (from < 0 || to < 0) return;
    ordered.splice(to, 0, ordered.splice(from, 1)[0]);
    setCollections(ordered);
    setSavingCollectionOrder(true);
    try {
      await reorderCollections(account.session.access_token, ordered.map((collection) => collection.id));
      setToast('Collection order saved.');
    } catch {
      setCollections(collections);
      setToast('Collection order could not be saved.');
    } finally {
      setSavingCollectionOrder(false);
    }
  };
  const clearCollectionDrag = () => {
    setDraggedCollectionId(null);
    setCollectionDropTarget(null);
  };
  const draggedCollectionIndex = displayedCollections.findIndex((collection) => collection.id === draggedCollectionId);
  const tvLibraryState = data.selectedLibrary?.id
    ? libraryLoadStates[libraryRequestKey(accountScope, data.collectionId, data.selectedLibrary.id)]
    : null;

  const christmasRoom = homeFeatures.theme;
  const christmasInJuly = homeFeatures.christmasInJulyTheme;
  const christmasDecorations = christmasRoom || christmasInJuly;

  return (
    <div className={cls('app-shell media-only-shell public-media-shell', tv && 'tv-shell',
      !tv && navCollapsed && 'nav-collapsed', sharedMode && 'shared-collection-shell',
      christmasRoom && 'christmas-room', homeFeatures.newYearTheme && 'new-year-room',
      homeFeatures.valentineTheme && 'valentine-room', homeFeatures.easterTheme && 'easter-room',
      homeFeatures.aprilFoolsTheme && 'april-fools-room', christmasInJuly && 'christmas-in-july-room',
      homeFeatures.halloweenTheme && 'halloween-room')}>
      <div className="paper-texture" />
      {christmasRoom && !tv && <div className="christmas-snow" aria-hidden="true" />}
      {tv ? <Suspense fallback={<InitialLoadingScreen stage="brand" />}>
        <TvRoom
          data={viewData} accountScope={accountScope} account={account}
          homeNavLabel={homeNavLabel} clubPageTitle={showClubHome ? clubPageTitle : null} christmasDecorations={christmasDecorations}
          collections={displayedCollections} collectionId={collectionId || data.collectionId} mainWatchlistId={MAIN_WATCHLIST_ID}
          clubs={memberClubs} selectedClubId={clubId} onSelectClub={chooseMainWatchlist}
          loading={collectionLoading || homeLoading || tvLibraryState?.status === 'loading'} error={tvLibraryState?.error || error}
          onRetry={() => data.selectedLibrary?.id ? loadLibrary(data.selectedLibrary.id, { fresh: true }) : refresh({ fresh: true })}
          onSelectCollection={(id) => selectCollection(id, { historyMode: 'none' })}
          onSelectLibrary={(id) => loadLibrary(id)} onPrepareCollection={prepareCollection}
          onOpenItem={openMediaDrawer} onOpenAccount={() => setAccountOpen(true)} notify={setToast}
          renderCollectionAvatar={(collection) => <UserAvatar person={collectionOwnerIdentity(collection, userHub?.users, account?.profile)} size="nav" />}
          accountAvatar={account && <UserAvatar person={account.profile} size="nav" />}
          credits={<ProviderCredits links={false} />}
          modalOpen={Boolean(selectedMedia || accountOpen || recoveryOpen || fightClubPrompt || featuresVisible || preferencesVisible || datePrompt || confirmation)}
          getSearchText={mediaSearchText} getTags={mediaDisplayTags} getSection={mediaSection} getTitle={cleanImportedMediaTitle}
          getPosterUrl={cardPosterUrl} Poster={ProgressivePoster}
          CardDetails={TvCardDetails}
          onRandom={(pool, shelfId) => openRandomMedia(pool, shelfId, {
            data: isHomeFeatureShelf(shelfId) ? viewData : dataRef.current,
            prepareDetails: () => ensureSectionDetails(dataRef.current?.selectedLibrary?.type || rememberedSection.current),
            openMedia: openMediaDrawer,
            notify: setToast,
          })}
        />
      </Suspense> : <>
      <aside className={cls('sidebar', mobileNav && 'open')}>
        <button className="brand" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>
          <span className="brand-mark">KM{christmasDecorations && <ChristmasHat />}</span>
          <span><strong>Kit’s Media<br />Room</strong></span>
        </button>
        {!sharedMode && <nav>
          {data?.storage === 'supabase' && <button className={data.mainWatchlist ? 'active' : ''} onClick={() => selectCollection(MAIN_WATCHLIST_ID)}><ListOrdered size={17} />{homeNavLabel}</button>}
          <small className="collection-nav-label">COLLECTIONS</small>
          {data?.storage === 'supabase' && displayedCollections.map((collection, index) => {
            const dropMarker = collectionDropTarget === collection.id && draggedCollectionIndex !== index
              ? draggedCollectionIndex < index ? 'drop-after' : 'drop-before'
              : '';
            const isActiveCollection = collection.id === (collectionId || data?.collectionId);
            const activeLibraryId = isActiveCollection ? data?.selectedLibrary?.id : null;
            const accessibleLibraries = collectionLibrariesById[collection.id]
              || (data?.collectionId === collection.id && !data?.mainWatchlist ? data.libraries : []);
            const recentLibraries = resolveRecentLibraries(
              accessibleLibraries,
              recentLibrariesByCollection[collection.id] || [],
            );
            return <div className="collection-nav-group" key={collection.id}>
              <div className={cls('collection-nav-entry', dropMarker)}
                onDragOver={(event) => {
                  if (!isAdmin || !draggedCollectionId || savingCollectionOrder) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  setCollectionDropTarget(collection.id);
                }}
                onDragLeave={(event) => {
                  if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                  setCollectionDropTarget((target) => target === collection.id ? null : target);
                }}
                onDrop={(event) => {
                  if (!draggedCollectionId) return;
                  event.preventDefault();
                  void moveCollection(draggedCollectionId, collection.id);
                  clearCollectionDrag();
                }}>
                <button draggable={isAdmin && !savingCollectionOrder} className={isActiveCollection ? 'active' : ''} onClick={() => selectCollection(collection.id)} onDragStart={(event) => {
                  if (!isAdmin || savingCollectionOrder) return;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', collection.id);
                  setDraggedCollectionId(collection.id);
                }} onDragEnd={clearCollectionDrag}>
                  <UserAvatar person={collectionOwnerIdentity(collection, userHub?.users, account?.profile)} size="nav" /><span>{collection.title}</span>
                </button>
                {isAdmin && <OrderButtons label={collection.title} canMoveUp={index > 0} canMoveDown={index < displayedCollections.length - 1} disabled={savingCollectionOrder} onMove={(direction) => moveCollection(collection.id, displayedCollections[index + direction].id)} />}
              </div>
              {recentLibraries.length > 0 && <div className={cls('collection-nav-sublinks', !SHOW_RECENT_LIBRARIES_ON_MOBILE && 'desktop-only')} role="group" aria-label={`Recent libraries in ${collection.title}`}>
                {recentLibraries.map((library) => {
                  const isCurrentLibrary = isActiveCollection && activeLibraryId === library.id;
                  return <button
                    key={library.id}
                    type="button"
                    className={cls('collection-nav-sublink', isCurrentLibrary && 'is-current')}
                    aria-current={isCurrentLibrary ? 'page' : undefined}
                    title={`${library.name} — ${collection.title}`}
                    onClick={() => selectCollection(collection.id, { libraryId: library.id })}
                  ><span>{library.name}</span></button>;
                })}
              </div>}
            </div>;
          })}
        </nav>}
        {sharedMode && <div className="sidebar-bottom">
          <div className="drive-state">
            <span>
              <strong>Shared Collection</strong>
              <small>Read-only link</small>
            </span>
          </div>
        </div>}
      </aside>

      {mobileNav && <button className="scrim" onClick={() => setMobileNav(false)} aria-label="Close menu" />}

      <div className="workspace">
        <header className="topbar">
          {christmasDecorations && <ChristmasLights />}
          <div className="topbar-search">
            <button className="mobile-menu" onClick={() => setMobileNav(true)} aria-label="Open menu"><Menu size={20} /></button>
            <button className="nav-toggle" onClick={() => setNavCollapsed((current) => !current)} aria-label={navCollapsed ? 'Open navigation' : 'Close navigation'} title={navCollapsed ? 'Open navigation' : 'Close navigation'}>{navCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}</button>
            <button className="search-trigger" onClick={openGlobalSearch} aria-label="Search collection">
              <Search size={17} /><span>Search the collection…</span><kbd>Ctrl K</kbd>
            </button>
          </div>
          {christmasDecorations && <span className="christmas-top-ornament" aria-hidden="true" />}
          <div className="top-actions">
            {sharedMode && <span className="shared-mode-badge"><Link2 size={14} />Shared Collection</span>}
            <div className="topbar-home-nav" ref={setHomeHeaderSlot} />
            {canShareCollection && <Button className="share-collection-button" icon={Share2} onClick={() => setShareOpen(true)}>Share Collection</Button>}
            {account?.profile?.approved_at && !account.profile.deactivated_at && <Button className="users-button topbar-action-button" icon={Users} onClick={() => setUsersOpen(true)}>Users{userHub?.notification_count > 0 && <b>{userHub.notification_count}</b>}</Button>}
            {authLoading ? <span className="account-state">Checking account…</span> : (
              <Button className={cls('account-button', account && 'signed-in-account')} icon={account ? undefined : LogIn} aria-label={account ? `Open account for ${personDisplayName(account.profile)}${pendingWatchlistRequests.length ? `, ${pendingWatchlistRequests.length} watchlist requests` : ''}` : 'Sign in'} onClick={() => setAccountOpen(true)}>
                {account ? <><UserAvatar person={account.profile} size="account" /><span className="account-desktop-label">{personDisplayName(account.profile)}{viewAsAdmin ? ' - Admin view' : ''}</span>{pendingWatchlistRequests.length > 0 && <b className="account-request-badge">{pendingWatchlistRequests.length}</b>}</> : <span className="account-desktop-label">Sign in</span>}
              </Button>
            )}
          </div>
        </header>

        {error && <div className="error-banner">{sharedMode ? 'The shared collection could not refresh. Access may have been closed or revoked.' : `The public collection could not refresh: ${error}`}</div>}

        <main className={cls(collectionLoading && 'collection-loading')} aria-busy={collectionLoading || homeLoading}>
          <MediaView key={data.collectionId} data={viewData} clubHome={clubHome} homeHeaderSlot={homeHeaderSlot} pendingAdditions={savingAdditions.filter((entry) => entry.collectionId === data.collectionId).map(({ pending }) => pending)} reviewingAddition={reviewingAddition} onCloseAddReview={() => setReviewAdditionId(null)} onAddMedia={saveAddedMedia} activityCanRecord={activityCanRecord} activityPreview={activityPreview} canonicalTitlesAvailable={canonicalTitlesAvailable} canonicalTitlesPreview={canonicalTitlesPreview} canonicalIdentityPreview={canonicalIdentityPreview} openClubMedia={openClubMedia} onOpenWrapped={!homeLoading && wrappedAvailable ? () => openWrapped(false) : null} itemPlacement={itemPlacement} placementPreview={placementPreview} showClubHome={showClubHome} homeNavLabel={homeNavLabel} loading={collectionLoading || homeLoading} loadError={error} libraryLoadState={data.selectedLibrary?.id ? libraryLoadStates[libraryRequestKey(accountScope, data.collectionId, data.selectedLibrary.id)] : null} initialSection={rememberedSection.current} onLoadSection={loadSection} onLoadLibrary={loadLibrary} onRetryLibrary={() => data.selectedLibrary?.id ? loadLibrary(data.selectedLibrary.id, { fresh: true }) : refresh({ fresh: true, targetCollectionId: data.collectionId })} onInvalidateLibrary={invalidateLibrary} onSaveLibraryOrder={(ordered) => saveLibraryOrder(data.collectionId, ordered)} onEnsureSectionDetails={ensureSectionDetails} onSectionChange={(section) => { rememberedSection.current = section; if (!sharedMode) writeLastPage(account?.profile?.id, data.collectionId, section); }} onDataChange={(nextData) => { dataRef.current = nextData; setData(nextData); cacheSnapshot(nextData, nextData.collectionId); }} notify={setToast} openMedia={openMediaDrawer} canEdit={canEditCollection} canReact={canReact} currentUserId={account?.profile?.id} onReaction={saveReaction} isAdmin={isAdmin} accessToken={account?.session?.access_token} refresh={refresh} requestConfirmation={setConfirmation} mainWatchlistTitle={mainWatchlistTitle} mainWatchlistClubs={memberClubs} mainWatchlistClubId={clubId} onMainWatchlistClubChange={chooseMainWatchlist} onExport={() => exportCollection(data)} onStarRatingChange={saveStarRating} isStarRatingPending={isStarRatingPending} ownCollection={ownCollection} loadCopyDestinations={async () => ownCollection ? loadMediaSnapshot({ fresh: true, collectionId: ownCollection.id, libraryId: readLastLibrary(ownCollection.id), accessToken }) : null} sourceOwnerName={personDisplayName(collectionOwnerIdentity(collections.find((entry) => entry.id === data.collectionId), userHub?.users, account?.profile), 'Collection owner')} collaborationCandidates={(userHub?.users || []).filter((user) => user.friend || user.shared_clubs?.length)} collaborativeShelfIds={collaborativeShelfIds} shareToken={shareToken} />
        </main>
        <footer><span>Published from Kit’s Local Media Room.</span><ProviderCredits /></footer>
      </div>

      </>}
      {selectedMedia && (
        <MediaDrawer
          item={selectedMedia}
          tv={tv}
          onLogItem={canOpenLogItem ? () => openLogItem() : undefined}
          blockingDialog={Boolean(confirmation || logVisible)}
          socialAccessToken={canReact && data.storage === 'supabase' ? accessToken : null}
          detailsPending={selectedMediaNeedsDetails && unavailableDetailId !== selectedMedia.database_id}
          randomizerSelected={selectedMedia.item_id === randomizerSelectionId}
          shelves={active(data.mainWatchlist ? data.mediaShelves : (data.mediaShelves || []).filter((shelf) => shelf.library_id ? shelf.library_id === selectedMedia.library_id : shelf.section === mediaSection(selectedMedia)))}
          membershipShelves={active(data.mainWatchlist ? data.mediaShelves : (data.mediaShelves || []).filter((shelf) => {
            const library = data.libraries?.find((entry) => entry.id === shelf.library_id);
            return library ? !library.deleted_at && library.type === mediaSection(selectedMedia) : shelf.section === mediaSection(selectedMedia);
          }))}
          libraries={data.mainWatchlist ? [] : data.libraries}
          originShelfId={selectedMediaOriginShelfId}
          onLoadShelves={!sharedMode && !data.mainWatchlist && data.libraries?.length ? () => loadCompatibleShelves(
            data.collectionId,
            data.libraries.filter((entry) => !entry.deleted_at && entry.type === mediaSection(selectedMedia)).map((entry) => entry.id),
            accessToken,
          ) : undefined}
          onClose={closeSelectedMedia}
          canEdit={!tv && canEditSelectedMedia}
          notesAvailable={notesAvailable && canReact && data.storage === 'supabase' && unavailableDetailId !== selectedMedia.database_id}
          canEditNotes={canEditSelectedMedia || Boolean(ownCollection && ownCollection.id === selectedMediaCollectionId)}
          canSetOwned={tv ? Boolean(canReact && selectedMedia.database_id && !selectedMedia.deleted_at && (selectedSourceCollection?.owner_id === account?.profile?.id || canEditCollection)) : canEditSelectedMedia}
          canManageShelves={canEditCollection && !selectedMedia.deleted_at}
          canRate={!tv && canEditCollection}
          starRatingPending={isStarRatingPending(selectedMedia)}
          onStarRatingChange={(starRating) => saveStarRating(selectedMedia.database_id, starRating)}
          canReviewPoster={Boolean((canEditSelectedMedia || isAdmin) && !data.mainWatchlist && selectedMedia.type !== 'other')}
          canonicalTitlesAvailable={canonicalTitlesAvailable}
          canonicalTitlesPreview={canonicalTitlesPreview}
          canonicalIdentityPreview={canonicalIdentityPreview}
          isAdmin={isAdmin}
          onLoadVersionContext={canonicalTitlesAvailable && accessToken ? () => getMediaItemVersionContext(accessToken, selectedMedia.database_id, { cataloguePreview: canonicalTitlesPreview }) : undefined}
          onSaveCanonicalDefaults={isAdmin && canonicalTitlesAvailable && accessToken ? async (titleId, nextDefaults, reason) => {
            await updateCanonicalTitleDefaults(accessToken, titleId, nextDefaults, reason, { cataloguePreview: canonicalTitlesPreview });
            await clearSnapshotCaches({ persistent: true });
            setMetadataRevision((value) => value + 1);
            setHomeRefresh((value) => value + 1);
            await refresh({ fresh: true });
            setToast('Canonical defaults saved.');
          } : undefined}
          onFindPosters={() => searchPosterCandidates(account.session.access_token, selectedMedia.database_id, { cataloguePreview: canonicalTitlesPreview })}
          onChoosePoster={async (posterUrl) => {
            const previousData = data;
            const optimisticData = applyPropagatedMediaUpdate(data, {
              targetItemId: selectedMedia.database_id,
              affectedItemIds: [selectedMedia.database_id],
              descriptiveChanges: { poster_url: posterUrl },
              entryChanges: { updated_at: new Date().toISOString() },
            });
            setData(optimisticData);
            cacheSnapshot(optimisticData, data.collectionId);
            snapshotCache.current.delete(MAIN_WATCHLIST_ID);
            try {
              const result = await choosePosterCandidate(account.session.access_token, selectedMedia.database_id, posterUrl, { cataloguePreview: canonicalTitlesPreview });
              const invalidLibraries = collectInvalidatedLibraryIds(dataRef.current, result?.affected_library_ids, result?.affected_item_ids, selectedMedia.library_id);
              await Promise.all(invalidLibraries.map((libId) => deleteCachedSection({ accountScope, collectionId: data.collectionId, libraryId: libId })));
              await refresh({ fresh: true });
              setToast('Poster saved.');
            } catch (error) {
              setData((currentData) => currentData?.collectionId === previousData.collectionId ? previousData : currentData);
              cacheSnapshot(previousData, previousData.collectionId);
              setToast('That poster could not be saved. Previous artwork restored.');
              throw error;
            }
          }}
          onFindDetails={() => searchDetailCandidates(account.session.access_token, selectedMedia.database_id, { cataloguePreview: canonicalTitlesPreview })}
          onChooseDetails={async (candidate) => {
            const result = await chooseDetailCandidate(account.session.access_token, selectedMedia.database_id, candidate, { cataloguePreview: canonicalTitlesPreview });
            const invalidLibraries = collectInvalidatedLibraryIds(dataRef.current, result?.affected_library_ids, result?.affected_item_ids, selectedMedia.library_id);
            await Promise.all(invalidLibraries.map((libId) => deleteCachedSection({ accountScope, collectionId: data.collectionId, libraryId: libId })));
            await refresh({ fresh: true });
            setToast(`${Object.keys(result?.applied || {}).length} new details saved.`);
          }}
          onUpdate={async (changes, messages = {}, options = {}) => {
            const targetCollectionId = data.collectionId;
            const databaseId = selectedMedia.database_id;
            const { resetFields = [], resetAllOverrides = false } = options;
            const previousSnapshot = dataRef.current?.collectionId === targetCollectionId ? dataRef.current : snapshotCache.current.get(targetCollectionId);
            const { descriptive, entry } = splitMediaChanges(changes);
            const savingNote = notesAvailable && supportsMediaNotes(selectedMedia)
              && (Object.hasOwn(changes, 'notes') || Object.hasOwn(changes, 'notes_spoiler'));
            const updateSeasonalNote = (value) => {
              if (savingNote && selectedSeasonalMedia) {
                setSeasonalDetails((current) => current?.key === accessToken && current.details.id === databaseId
                  ? { ...current, details: { ...current.details, notes: value.notes, notes_spoiler: Boolean(value.notes && value.notes_spoiler) } }
                  : current);
              }
            };
            const isSharedOwnerEdit = Boolean(canonicalTitlesAvailable && canEditCollection && (Object.keys(descriptive).length || resetFields.length || resetAllOverrides));
            const optimisticChanges = {
              ...changes,
              ...(changes.notes === null ? { notes_spoiler: false } : {}),
              updated_at: new Date().toISOString(),
            };
            const applySnapshot = (next) => {
              if (!next) return;
              if (dataRef.current?.collectionId === targetCollectionId) {
                dataRef.current = next;
                setData(next);
              }
              cacheSnapshot(next, targetCollectionId);
            };
            if (previousSnapshot && !resetFields.length && !resetAllOverrides) {
              applySnapshot(applyPropagatedMediaUpdate(previousSnapshot, {
                targetItemId: databaseId,
                affectedItemIds: [databaseId],
                descriptiveChanges: isSharedOwnerEdit ? descriptive : {},
                entryChanges: isSharedOwnerEdit ? { ...entry, updated_at: optimisticChanges.updated_at } : optimisticChanges,
              }));
            }
            updateSeasonalNote({ ...selectedMedia, ...changes });
            try {
              if (canonicalTitlesAvailable || savingNote) {
                const result = await saveMediaItemDetails(account.session.access_token, databaseId, changes, {
                  resetFields,
                  resetAllOverrides,
                  cataloguePreview: canonicalTitlesPreview,
                  noteSave: savingNote,
                  notesPreview,
                });
                if (savingNote) {
                  if (result?.item) updateSeasonalNote(result.item);
                  activity.reload();
                }
                const current = dataRef.current?.collectionId === targetCollectionId ? dataRef.current : snapshotCache.current.get(targetCollectionId);
                if (current && result?.item) {
                  applySnapshot(applyPropagatedMediaUpdate(current, {
                    targetItemId: databaseId,
                    updatedItem: result.item,
                    affectedItemIds: result.affected_item_ids ?? [databaseId],
                    descriptiveChanges: resetAllOverrides ? {} : Object.fromEntries(
                      [...Object.keys(descriptive), ...resetFields]
                        .filter((field) => Object.hasOwn(result.item, field))
                        .map((field) => [field, result.item[field]]),
                    ),
                  }));
                }
                const affectedLibraries = collectInvalidatedLibraryIds(current, result?.affected_library_ids, result?.affected_item_ids, selectedMedia.library_id);
                await Promise.all(affectedLibraries.map((libId) => invalidateLibrary(libId, selectedMediaCollectionId || targetCollectionId)));
                snapshotCache.current.delete(MAIN_WATCHLIST_ID);
                if (resetFields.length || resetAllOverrides) {
                  void refresh({ fresh: true }).catch(() => undefined);
                }
              } else {
                const updated = await updateMediaItem(account.session.access_token, databaseId, changes);
                const current = dataRef.current?.collectionId === targetCollectionId ? dataRef.current : snapshotCache.current.get(targetCollectionId);
                if (current) {
                  applySnapshot(applyPropagatedMediaUpdate(current, {
                    targetItemId: databaseId,
                    updatedItem: updated,
                    affectedItemIds: [databaseId],
                  }));
                }
                snapshotCache.current.delete(MAIN_WATCHLIST_ID);
              }
              setToast(messages.success || 'Media details saved.');
            } catch (error) {
              if (previousSnapshot) applySnapshot(previousSnapshot);
              updateSeasonalNote(selectedMedia);
              setToast(messages.failure || 'Media details could not be saved.');
              throw error;
            }
          }}
          onMoveShelf={async (source, destination) => {
            const answer = await askForLoggedDate(selectedMedia, destination);
            if (!answer) return false;
            const result = await persistThenScheduleEasterEgg(
              () => moveMediaToShelf(accessToken, selectedMedia.database_id, source.shelf_id, destination.shelf_id, { date: answer.date, datePreview, placementPreview }),
              !selectedMedia.lists.includes(destination.shelf_id) && isWatchlistShelf(destination) ? () => triggerFightClubEasterEgg(selectedMedia) : null,
            );
            const current = dataRef.current;
            if (current?.collectionId === data.collectionId) {
              const next = {
                ...current,
                media: current.media.map((item) => item.database_id === selectedMedia.database_id ? {
                  ...item,
                  library_id: result.library_id,
                  logged_on: result.logged_on ?? item.logged_on,
                  lists: result.memberships.map((membership) => membership.shelf_id),
                  list_positions: Object.fromEntries(result.memberships.map((membership) => [membership.shelf_id, membership.position])),
                } : item),
              };
              dataRef.current = next;
              setData(next);
              cacheSnapshot(next, next.collectionId);
            }
            snapshotCache.current.delete(MAIN_WATCHLIST_ID);
            await clearUnloadedShelfCaches(data, mediaSection(selectedMedia));
            setToast(`Moved to ${destination.name}.`);
            rememberPromptChoice(answer);
          }}
          onUpdateShelves={async (currentShelfIds, selectedShelfIds, changedShelf) => {
            const answer = await askForLoggedDate(selectedMedia, selectedShelfIds.includes(changedShelf.shelf_id) ? changedShelf : null);
            if (!answer) return false;
            const previousData = data;
            const addedToWatchlist = !currentShelfIds.includes(changedShelf.shelf_id) && isWatchlistShelf(changedShelf);
            const optimisticData = applyShelfMemberships(data, selectedMedia.database_id, selectedShelfIds, itemPlacement, answer.date);
            setData(optimisticData);
            cacheSnapshot(optimisticData, data.collectionId);
            snapshotCache.current.delete(MAIN_WATCHLIST_ID);
            try {
              await persistThenScheduleEasterEgg(
                () => replaceMediaShelfMemberships(account.session.access_token, selectedMedia.database_id, currentShelfIds, selectedShelfIds, { date: answer.date, datePreview, placementPreview }),
                addedToWatchlist ? () => triggerFightClubEasterEgg(selectedMedia) : null,
              );
            } catch (error) {
              setData((currentData) => currentData?.collectionId === previousData.collectionId ? previousData : currentData);
              cacheSnapshot(previousData, previousData.collectionId);
              setToast('Shelf membership could not be saved. Previous shelves restored.');
              throw error;
            }
            await clearUnloadedShelfCaches(data, mediaSection(selectedMedia));
            setToast('Shelf membership saved.');
            rememberPromptChoice(answer);
            void refresh({ fresh: true }).catch(() => setToast('Shelf membership saved. Reload to refresh shelf positions.'));
          }}
          canReact={canReact && (!tv || (Boolean(selectedMedia.database_id) && !selectedMedia.deleted_at))}
          currentUserId={account?.profile?.id}
          onReaction={(kind, enabled) => saveReaction(selectedMedia, kind, enabled)}
          watchlistRequest={pendingWatchlistRequest}
          watchlistRequestActions={watchlistRequestActions}
          watchlistRequestBusy={watchlistRequestBusy}
          onRequestStampRemoval={createStampRemovalRequests}
          onRequestMove={createMoveRequest}
          onRespondWatchlistRequest={answerPendingWatchlistRequest}
          onDismissWatchlistRequest={() => setPendingWatchlistRequest(null)}
          sourceCollectionTitle={selectedSourceCollectionTitle}
          canImport={!tv && canImportSelectedMedia}
          onImport={beginMediaImport}
          onDelete={confirmDeleteSelectedMedia}
          onRestore={async () => { await setMediaDeleted(account.session.access_token, selectedMedia.database_id, false); await refresh({ fresh: true }); setToast('Media restored.'); }}
        />
      )}
      {logVisible &&
        <MediaActivity key={logItem.key} item={selectedMedia} title={cleanImportedMediaTitle(selectedMedia.title)}
          sourceShelf={logSourceShelf} library={logItem.libraries.find((entry) => entry.id === (logSourceShelf?.library_id || selectedMedia.library_id))}
          libraries={logItem.libraries} librariesLoading={logItem.librariesLoading} onRetryLibraries={() => loadLogLibraries(logItem)}
          canRecord={activityCanRecord} replaceHistoryEntry={logItem.fromConfirmation} useDialogEscape={useEscape}
          onClose={() => setLogItem(null)}
          onLoad={loadLogActivity}
          onSave={saveLogItem} onAssign={assignLoggedShelf} onCreateShelf={createLoggedShelf} onLoadShelves={loadLogShelves}
          renderCreateShelf={({ library, libraries, onChangeLibrary, librariesLoading, onRetryLibraries, canCreate, pendingAssignment, onClose, onCreate }) =>
            <CreateShelfDialog section={library?.type} terminology={library} nested library={library} libraries={libraries}
              onChangeLibrary={onChangeLibrary} librariesLoading={librariesLoading} onRetryLibraries={onRetryLibraries}
              canCreate={canCreate} pendingAssignment={pendingAssignment} onClose={onClose} onSave={onCreate} />}
        />
      }

      {importDraft && <AddMediaDialog
        section={importDraft.destinationSection}
        shelves={importDraft.shelves}
        shelfLibraries={importDraft.libraries}
        initialItem={importDraft.item}
        importInspection={importDraft.importInspection}
        importInspectionLoading={importDraft.inspectionLoading}
        canonicalTitlesAvailable={canonicalTitlesAvailable}
        canonicalTitlesPreview={canonicalTitlesPreview}
        sourceCollectionTitle={importDraft.sourceCollectionTitle}
        importMode
        shelvesLoading={importDraft.shelvesLoading}
        shelvesError={importDraft.shelvesError}
        onRetryShelves={() => loadImportDestination(importDraft.key, importDraft.destinationCollectionId, importDraft.destinationSection, importDraft.item.database_id)}
        onClose={() => setImportDraft(null)}
        onSave={saveImportedMedia}
      />}

      {searchOpen && (
        <SearchModal
          data={data}
          query={searchQuery}
          setQuery={setSearchQuery}
          onClose={() => setSearchOpen(false)}
          onOpen={(id) => {
            setSearchOpen(false);
            setRandomizerSelectionId(null);
            setSelectedMediaId(id);
            setSelectedMediaOriginShelfId(null);
            setLogItem(null);
          }}
        />
      )}

      {accountOpen && (
        <AccountDialog
          account={account}
          onClose={() => setAccountOpen(false)}
          onSignedIn={(nextAccount) => {
            clearSnapshotCaches();
            setAccount(nextAccount);
            setViewAsAdmin(false);
            setAccountOpen(false);
            setLandingApplied(false);
            userSelectedCollection.current = false;
            requestLoginHandled.current = '';
            collaborationLoginHandled.current = '';
            setCollaborationInvitePopup(null);
            setToast('Signed in securely.');
          }}
          onSignedOut={() => {
            homeFeatures.clearPreview();
            clearShelfMatchResumeForUser(viewerId);
            setFeaturesOpen(false);
            setWrappedDemo(false);
            setWrappedClubId(null);
            setSeasonalDetails(null);
            clearSnapshotCaches();
            setAccount(null);
            setViewAsAdmin(false);
            setAccountOpen(false);
            setLandingApplied(false);
            userSelectedCollection.current = false;
            requestLoginHandled.current = '';
            collaborationLoginHandled.current = '';
            setPendingWatchlistRequest(null);
            setCollaborationInvitePopup(null);
            setWatchlistRequestListOpen(false);
            setToast('Signed out.');
          }}
          onManageUsers={() => { setAccountOpen(false); setAdminOpen(true); }}
          onOpenFeatures={homeFeatures.admin ? () => { setAccountOpen(false); setFeaturesOpen('release'); } : null}
          activityDevicePreview={!tv && homeFeatures.admin && homeFeatures.permanent.media_activity && !activityCanRecord
            ? { checked: activityPreview, onChange: (checked) => homeFeatures.setPreview({ media_activity: checked }) } : null}
          onOpenShelfMatches={homeFeatures.admin && activeClub ? () => { setAccountOpen(false); setFeaturesOpen('catalogue'); } : null}
          onOpenPreferences={homeFeatures.enabled('account_settings') ? () => { setAccountOpen(false); setPreferencesOpen(true); } : null}
          onOpenWrappedArchive={archiveAvailable ? () => { setAccountOpen(false); openWrapped(true); } : null}
          watchlistRequests={tv ? [] : pendingWatchlistRequests}
          collaborationNotifications={tv ? [] : userHub?.shelf_collaboration_notifications || []}
          tv={tv}
          onOpenCollaboration={openCollaborativeShelf}
          onOpenWatchlistRequest={async (request) => {
            const opened = await openPendingWatchlistRequest(request);
            if (opened) setAccountOpen(false);
            return opened;
          }}
          viewAsAdmin={viewAsAdmin}
          onViewAsAdminChange={setViewAsAdmin}
          onAccountUpdated={async (profile) => { setAccount((current) => ({ ...current, profile })); const nextCollections = await loadPublicCollections({ fresh: true, accessToken }); setCollections(nextCollections); await clearSnapshotCaches({ persistent: true }); await refresh({ fresh: true, targetCollectionId: data.collectionId }); setToast('Account settings saved.'); }}
          notify={setToast}
        />
      )}
      {recoveryOpen && <RecoveryPasswordDialog account={account} onClose={() => setRecoveryOpen(false)} onComplete={async () => { await signOut(); homeFeatures.clearPreview(); clearShelfMatchResumeForUser(viewerId); setAccount(null); setRecoveryOpen(false); setAccountOpen(true); window.history.replaceState({}, '', appSiteUrl()); setToast('Password updated. Sign in with your new password.'); }} />}

      {shareOpen && ownCollection && <ShareCollectionDialog accessToken={accessToken} collectionId={ownCollection.id} collectionTitle={ownCollection.title} notify={setToast} onClose={() => setShareOpen(false)} />}
      {usersOpen && <UsersDialog accessToken={accessToken} currentUser={account.profile} hub={userHub} setHub={setUserHub} refreshHub={refreshUserHub} notify={setToast} onClose={() => setUsersOpen(false)} onVisibilityChanged={async () => { const nextCollections = await loadPublicCollections({ fresh: true, accessToken }); setCollections(nextCollections); await clearSnapshotCaches({ persistent: true }); }} />}

      {watchlistRequestListOpen && <WatchlistRequestListDialog requests={userHub?.watchlist_requests || []} onOpen={(request) => openPendingWatchlistRequest(request, { fromList: true })} onClose={() => setWatchlistRequestListOpen(false)} />}
      {collaborationInvitePopup && <ShelfCollaborationInviteDialog notification={collaborationInvitePopup} onOpen={() => openCollaborativeShelf(collaborationInvitePopup)} onDismiss={() => acknowledgeCollaborationInvite(collaborationInvitePopup)} />}

      {adminOpen && <AdminUsers accessToken={accessToken} clubs={adminClubs} onClubsChange={setAdminClubs} mainWatchlistClubId={adminMainClubId} onMainWatchlistClubChange={(clubId) => {
        if (clubId) window.localStorage.setItem(ADMIN_MAIN_CLUB_KEY, clubId);
        else window.localStorage.removeItem(ADMIN_MAIN_CLUB_KEY);
        snapshotCache.current.delete(MAIN_WATCHLIST_ID);
        setAdminMainClubId(clubId);
      }} requestConfirmation={setConfirmation} onClose={() => setAdminOpen(false)} onUsersChanged={async () => {
        const nextCollections = await loadPublicCollections({ fresh: true, accessToken });
        setCollections(nextCollections);
        await clearSnapshotCaches({ persistent: true });
        if (data.collectionId === MAIN_WATCHLIST_ID) {
          await refresh({ fresh: true, targetCollectionId: MAIN_WATCHLIST_ID });
        } else if (!nextCollections.some((collection) => collection.id === data.collectionId)) {
          const kit = nextCollections.find((collection) => collection.slug === 'kits-collection');
          if (kit) selectCollection(kit.id, { userInitiated: false });
        }
      }} />}
      {wrappedVisible && <Suspense fallback={<div className="wrapped-loading-layer" role="status">Opening Wrapped…</div>}>
        <WrappedRoom key={wrappedDemo ? 'sample' : wrappedClubId + (wrappedArchive ? '-archive' : '')}
          sample={wrappedDemo} archive={!wrappedDemo && wrappedArchive} club={wrappedDemo ? null : selectedMainWatchlistClub}
          viewerId={wrappedDemo ? null : viewerId} accessToken={wrappedDemo ? null : accessToken}
          preview={featurePreview(wrappedArchive && !wrappedDemo ? 'wrapped_archive' : 'wrapped_2026')} admin={homeFeatures.admin}
          onClose={closeWrapped} PosterImage={WrappedPosterImage} Shelf={WrappedShelf}
          renderDetails={(item, close) => <MediaDrawer key={item.id} item={item} onClose={close}
            wrappedSnapshot currentUserId={item.reactionControl?.currentUserId} skipWatchProviders={wrappedDemo || item.archived}
            sourceCollectionTitle={wrappedDemo ? 'Sample Wrapped' : 'Wrapped ' + (item.editionYear || 2026)} />} />
      </Suspense>}
      {datePrompt && <LoggedDatePrompt item={datePrompt.item} shelf={datePrompt.shelf} Button={Button} onAnswer={answerDatePrompt} />}
      {preferencesVisible && <AccountPreferences preferences={preferences} features={homeFeatures} Button={Button}
        onClose={() => { setPreferencesOpen(false); setAccountOpen(true); }} />}
      {featuresVisible && <FeaturesLayer settings={homeFeatures} club={activeClub} accountId={viewerId} accessToken={accessToken} catalogue={featuresOpen === 'catalogue'}
        confirming={Boolean(confirmation)} allowPublishedActivityPreview={!tv && !activityCanRecord} onConfirm={setConfirmation}
        onOpenDemo={tv ? null : () => { setFeaturesOpen(false); setWrappedDemo(true); }}
        onMetadataChange={() => setMetadataRevision((current) => current + 1)}
        onClose={() => { setFeaturesOpen(false); setAccountOpen(true); }} />}
      {confirmation && <ConfirmDialog {...confirmation} onClose={() => setConfirmation(null)}
        sourceShelfName={confirmation.logInsteadItemId === selectedMedia?.database_id ? logSourceShelf?.name : undefined}
        onLogInstead={confirmation.logInsteadItemId === selectedMedia?.database_id && logSourceShelf ? () => {
          setConfirmation(null);
          openLogItem(true);
        } : undefined} />}
      {fightClubPrompt && <FightClubDialog prompt={fightClubPrompt} onConfirm={() => fightClubSequence.current?.confirm()} />}
      {toast && <div className="toast"><Check size={16} />{toast}</div>}
      {failedAdditions.length > 0 && <div className="toast add-item-recovery" aria-label="Add Item drafts">
        {failedAdditions.map((entry) => <div className="add-item-recovery-row" key={entry.id}>
          <div role="alert"><strong>{cleanImportedMediaTitle(entry.pending.title)}</strong><span>{entry.message}</span></div>
          <button type="button" className="button quiet-button" onClick={() => reviewAddition(entry)}>Review draft</button>
          <button type="button" className="add-item-dismiss" aria-label={'Discard draft for ' + entry.pending.title} onClick={() => dismissAddition(entry.id)}><X size={16} /></button>
        </div>)}
      </div>}
    </div>
  );
}

function StarRating({ value, editable = false, pending = false, onChange, label = 'Star rating' }) {
  const rating = normalizeStarRating(value);
  const [preview, setPreview] = useState(null);
  const [saving, setSaving] = useState(false);
  const busy = saving || pending;
  const visibleRating = busy ? (rating ?? 0) : (preview ?? rating ?? 0);
  useEffect(() => { setPreview(null); }, [value, pending]);

  if (!editable) {
    return <span className="star-rating is-read-only" role="img" aria-label={`${label}: ${rating ? `${rating} out of 5` : 'not rated'}`}>
      {STAR_RATING_STEPS.map((step) => <span className={cls('star-half', step <= visibleRating && 'is-filled')} data-side={Number.isInteger(step) ? 'right' : 'left'} key={step} />)}
    </span>;
  }

  return <span className={cls('star-rating is-editable', busy && 'is-saving')} role="group" aria-label={label} onMouseLeave={() => setPreview(null)} onClick={(event) => event.stopPropagation()}>
    {STAR_RATING_STEPS.map((step) => <button
      type="button"
      className={cls('star-half', step <= visibleRating && 'is-filled')}
      data-side={Number.isInteger(step) ? 'right' : 'left'}
      aria-label={`${step} out of 5 stars`}
      aria-pressed={rating === step}
      title={`${step} out of 5`}
      disabled={busy}
      draggable="false"
      key={step}
      onMouseEnter={() => setPreview(step)}
      onFocus={() => setPreview(step)}
      onBlur={() => setPreview(null)}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={async (event) => {
        event.stopPropagation();
        const next = rating === step ? null : step;
        setPreview(next);
        setSaving(true);
        try { await onChange(next); } catch { setPreview(null); } finally { setSaving(false); }
      }}
    />)}
  </span>;
}

function MediaView({ data, clubHome, homeHeaderSlot, pendingAdditions, reviewingAddition, onCloseAddReview, onAddMedia, activityCanRecord, activityPreview, canonicalTitlesAvailable = false, canonicalTitlesPreview = false, canonicalIdentityPreview = false, openClubMedia, onOpenWrapped, itemPlacement, placementPreview, showClubHome, homeNavLabel, loading = false, loadError = '', libraryLoadState = null, initialSection, onLoadSection, onLoadLibrary, onRetryLibrary, onInvalidateLibrary, onSaveLibraryOrder, onEnsureSectionDetails, onSectionChange, onDataChange, notify, openMedia, canEdit, canReact, currentUserId, onReaction, isAdmin, accessToken, refresh, requestConfirmation, mainWatchlistTitle, mainWatchlistClubs, mainWatchlistClubId, onMainWatchlistClubChange, onExport, onStarRatingChange, isStarRatingPending, ownCollection, loadCopyDestinations, onViewCopiedShelf, sourceOwnerName, collaborationCandidates = [], collaborativeShelfIds = new Set(), shareToken }) {
  const [section, setSection] = useState(() => data.selectedLibrary?.type || (MEDIA_SECTIONS.has(initialSection) ? initialSection : 'screen'));
  const [query, setQuery] = useState('');
  const [listFilters, setListFilters] = useState([]);
  const [formatFilters, setFormatFilters] = useState([]);
  const [genreFilters, setGenreFilters] = useState([]);
  const [typeFilters, setTypeFilters] = useState([]);
  const [ratingFilters, setRatingFilters] = useState([]);
  const [ownershipFilters, setOwnershipFilters] = useState([]);
  const [stampFilters, setStampFilters] = useState([]);
  const [advancedSearchOpen, setAdvancedSearchOpen] = useState(false);
  const [creatingShelf, setCreatingShelf] = useState(false);
  const [addingMedia, setAddingMedia] = useState(false);
  const [bulkImportType, setBulkImportType] = useState(null);
  const [enrichingPosters, setEnrichingPosters] = useState(false);
  const [enrichingDetails, setEnrichingDetails] = useState(false);
  const [posterRetryUntil, setPosterRetryUntil] = useState(0);
  const [detailsRetryUntil, setDetailsRetryUntil] = useState(0);
  const [enrichmentClock, setEnrichmentClock] = useState(Date.now);
  const [importingBackup, setImportingBackup] = useState(false);
  const [binOpen, setBinOpen] = useState(false);
  const [binLibraries, setBinLibraries] = useState([]);
  const [binLoading, setBinLoading] = useState(false);
  const [binError, setBinError] = useState('');
  const [exportingBackup, setExportingBackup] = useState(false);
  const [shelfEditor, setShelfEditor] = useState(null);
  const [libraryEditor, setLibraryEditor] = useState(null);
  const [shelfTransfer, setShelfTransfer] = useState(null);
  const [addToShelfIds, setAddToShelfIds] = useState([]);
  const [optimisticShelfIds, setOptimisticShelfIds] = useState([]);
  const [optimisticShelfDetails, setOptimisticShelfDetails] = useState({});
  const [optimisticDeletedShelfIds, setOptimisticDeletedShelfIds] = useState([]);
  const [optimisticMediaItems, setOptimisticMediaItems] = useState([]);
  const [optimisticMainShelfIds, setOptimisticMainShelfIds] = useState([]);
  const backupInputRef = useRef(null);
  const shelfOrderTimerRef = useRef(null);
  const latestShelfOrderRef = useRef([]);
  const confirmedShelfOrderRef = useRef([]);
  const shelfOrderDirtyRef = useRef(false);
  const shelfOrderSavingRef = useRef(false);
  const creatingShelfRequestRef = useRef(false);

  const posterRetryAfter = enrichmentCooldownRemaining(posterRetryUntil, enrichmentClock);
  const detailsRetryAfter = enrichmentCooldownRemaining(detailsRetryUntil, enrichmentClock);
  const enrichmentCoolingDown = posterRetryAfter > 0 || detailsRetryAfter > 0;
  useEffect(() => {
    if (!enrichmentCoolingDown) return undefined;
    const updateClock = () => setEnrichmentClock(Date.now());
    const timer = window.setInterval(updateClock, 1000);
    document.addEventListener('visibilitychange', updateClock);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', updateClock);
    };
  }, [enrichmentCoolingDown, posterRetryUntil, detailsRetryUntil]);

  const currentLibrary = data.selectedLibrary || null;
  const previousLibraryIdRef = useRef(currentLibrary?.id || null);
  useEffect(() => {
    const nextLibraryId = currentLibrary?.id || null;
    if (previousLibraryIdRef.current && nextLibraryId && previousLibraryIdRef.current !== nextLibraryId) {
      setQuery('');
      clearAdvancedFilters();
    }
    previousLibraryIdRef.current = nextLibraryId;
  }, [currentLibrary?.id]);
  useEffect(() => {
    if (!currentLibrary?.type) return;
    setSection(currentLibrary.type);
    onSectionChange(currentLibrary.type);
  }, [currentLibrary?.id, currentLibrary?.type]);
  const sourceShelves = (data.mediaShelves || [])
    .filter((shelf) => data.mainWatchlist || (currentLibrary ? shelf.library_id === currentLibrary.id : shelf.section === section))
    .filter((shelf) => !shelf.deleted_at)
    .filter((shelf) => !optimisticDeletedShelfIds.includes(shelf.shelf_id));
  useEffect(() => {
    const sourceIds = sourceShelves.map((shelf) => shelf.shelf_id);
    confirmedShelfOrderRef.current = sourceIds;
    if (!shelfOrderDirtyRef.current && !shelfOrderSavingRef.current) {
      latestShelfOrderRef.current = sourceIds;
      setOptimisticShelfIds(sourceIds);
    }
  }, [data.collectionId, data.mediaShelves, currentLibrary?.id, section]);
  useEffect(() => () => window.clearTimeout(shelfOrderTimerRef.current), []);
  useEffect(() => { setOptimisticShelfDetails({}); }, [data.collectionId, data.mediaShelves, section]);
  useEffect(() => { setOptimisticMainShelfIds(data.mediaShelves.filter((shelf) => !shelf.deleted_at && shelf.section === 'screen' && shelf.showInMainWatchlist).map((shelf) => shelf.shelf_id)); }, [data.collectionId, data.mediaShelves]);
  const shelfIndex = new Map(optimisticShelfIds.map((id, index) => [id, index]));
  const shelves = sourceShelves.map((shelf) => ({
    ...shelf,
    ...(optimisticShelfDetails[shelf.shelf_id] || {}),
    canCollaborate: Boolean(shelf.canCollaborate || collaborativeShelfIds.has(shelf.shelf_id)),
  })).sort((a, b) => {
    if (showClubHome && (a.virtual || b.virtual || a.sourceOwnerId !== b.sourceOwnerId)) return 0;
    return (shelfIndex.get(a.shelf_id) ?? Number.MAX_SAFE_INTEGER) - (shelfIndex.get(b.shelf_id) ?? Number.MAX_SAFE_INTEGER);
  });
  const retryAddition = reviewingAddition?.collectionId === data.collectionId
    && reviewingAddition?.libraryId === currentLibrary?.id ? reviewingAddition : null;
  const initialAddShelfIds = retryAddition?.draft.shelfIds || addToShelfIds;
  const collaborativeAddShelf = !canEdit
    ? shelves.find((shelf) => initialAddShelfIds.includes(shelf.shelf_id) && shelf.canCollaborate)
    : null;
  const closeAddItem = () => {
    setAddingMedia(false);
    setAddToShelfIds([]);
    if (retryAddition) onCloseAddReview();
  };
  const addMediaShelves = canEdit ? shelves : collaborativeAddShelf ? [collaborativeAddShelf] : [];
  const retryReady = retryAddition && data.loadedLibraries?.includes(currentLibrary?.id);
  const items = active(visibleMediaWithAdditions(data.media, [...optimisticMediaItems, ...pendingAdditions]))
    .filter((item) => data.mainWatchlist || (
      mediaSection(item) === (currentLibrary?.type || section)
      && (!currentLibrary || item.library_id === currentLibrary.id || item.lists?.some((id) => shelfIndex.has(id)))
    ))
    .map((item) => ({ ...item, starRatingPending: isStarRatingPending(item), reactionControl: { canReact: canReact && !item.optimistic, currentUserId, onReaction } }));
  const deletedMedia = (data.media || []).filter((item) => item.deleted_at && (!currentLibrary || item.library_id === currentLibrary.id));
  const deletedShelves = (data.mediaShelves || []).filter((shelf) => shelf.deleted_at);
  const binCount = deletedMedia.length + deletedShelves.length + binLibraries.length;
  const formats = unique(items.flatMap(mediaDisplayTags)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const genres = unique(items.flatMap((item) => item.genres || [])).sort((a, b) => a.localeCompare(b));
  const sectionTypes = section === 'screen'
    ? [['film', 'Films'], ['television', 'Television']]
    : section === 'book'
      ? [['book', 'Books']]
      : section === 'game' ? [['game', 'Video games']] : [['other', currentLibrary?.plural || 'Items']];

  const matchesAny = (selected, values) => !selected.length || selected.some((value) => values.includes(value));
  const queryLower = query.trim().toLowerCase();
  const facets = {
    type: typeFilters, rating: ratingFilters, ownership: ownershipFilters,
    format: formatFilters, genre: genreFilters, interest: data.mainWatchlist ? stampFilters : [],
  };
  const hasContentFilters = Boolean(queryLower) || Object.values(facets).some((values) => values.length);
  const contentFiltered = hasContentFilters ? items.filter((item) => (
    (!queryLower || mediaSearchText(item).includes(queryLower)) && matchesMediaFacets(item, facets, mediaDisplayTags)
  )) : items;
  const activeLists = listFilters.filter((id) => !isHomeFeatureShelf(id) || shelves.some((shelf) => shelf.shelf_id === id));
  const randomPool = activeLists.length
    ? contentFiltered.filter((item) => matchesAny(activeLists, item.lists || []))
    : contentFiltered;
  const searchResults = queryLower
    ? [...new Map(randomPool.map((item) => [item.database_id || item.item_id, item])).values()]
    : [];
  const visibleShelves = shelves.filter((shelf) => !activeLists.length || activeLists.includes(shelf.shelf_id));
  const arrangedMedia = items.filter((item) => !item.optimistic);
  const arrangeItemsByShelf = indexShelfItems(arrangedMedia, data.media, shelves);
  const contentItemsByShelf = contentFiltered === items && arrangedMedia.length === items.length
    ? arrangeItemsByShelf
    : indexShelfItems(contentFiltered, data.media, shelves);
  const sectionLabel = data.mainWatchlist ? homeNavLabel : currentLibrary?.name || libraryTypeLabel(section);
  const singularLabel = data.mainWatchlist ? 'item' : (currentLibrary?.singular || libraryDefaults(section).singular).toLocaleLowerCase();
  const canReorderShelves = canEdit || Boolean(data.mainWatchlist && isAdmin);
  const reorderableShelves = shelves.filter((shelf) => !shelf.virtual);
  const canMoveShelf = (shelf, direction) => {
    if (!shelf || shelf.virtual) return false;
    const index = reorderableShelves.findIndex((row) => row.shelf_id === shelf.shelf_id);
    const adjacent = reorderableShelves[index + direction];
    return Boolean(adjacent && (!showClubHome || (shelf.sourceOwnerId && adjacent.sourceOwnerId === shelf.sourceOwnerId)));
  };
  const canCurateMain = Boolean(!data.mainWatchlist && currentLibrary?.type === 'screen' && (canEdit || isAdmin));
  const advancedFilterCount = [listFilters, typeFilters, stampFilters, ratingFilters, ownershipFilters, formatFilters, genreFilters]
    .reduce((total, values) => total + values.length, 0);
  const confirmedLoaded = Boolean(data.mainWatchlist || (currentLibrary
    ? data.loadedLibraries?.includes(currentLibrary.id)
    : data.loadedSections?.includes(section)));
  const loadView = libraryViewState({
    request: libraryLoadState,
    hasData: shelves.length > 0,
    confirmedLoaded,
    collectionPending: loading,
    collectionError: loadError,
  });
  const sectionLoading = loadView === 'loading';
  const prioritizeOpeningArt = !sectionLoading && !queryLower && window.scrollY === 0
    && !document.hidden && !prefersReducedData();
  const openingPosterSlots = window.matchMedia('(max-width: 580px)').matches ? 4 : SHELF_SET_SIZE;
  const sectionError = loadView === 'error' || loadView === 'content-error'
    ? (libraryLoadState?.error || loadError || 'That library could not be loaded.')
    : '';

  useEffect(() => {
    if (query.trim()) onEnsureSectionDetails?.(section).catch(() => notify('Some detailed search fields could not be loaded.'));
  }, [query, section]);

  const switchLibrary = (libraryId) => {
    if (!libraryId || libraryId === currentLibrary?.id) return;
    setQuery('');
    clearAdvancedFilters();
    void onLoadLibrary?.(libraryId, { navigate: true }).catch(() => notify('That library could not be loaded.'));
  };

  const loadCompleteCollection = async ({ details = false } = {}) => {
    let complete = data;
    if (data.mainWatchlist || data.storage !== 'supabase') return complete;
    if (data.libraries?.length) {
      const loaded = await Promise.all(data.libraries.map((library) => onLoadLibrary?.(library.id, { select: false })));
      complete = mostCompleteSnapshot(loaded, complete);
      if (details) {
        const detailed = await Promise.all(data.libraries.map((library) => onEnsureSectionDetails?.(library.type, library.id)));
        complete = mostCompleteSnapshot(detailed, complete, { details: true });
      }
    } else {
      const loaded = await Promise.all([...MEDIA_SECTIONS].map((nextSection) => onLoadSection?.(nextSection)));
      complete = mostCompleteSnapshot(loaded, complete);
      if (details) {
        const detailed = await Promise.all([...MEDIA_SECTIONS].map((nextSection) => onEnsureSectionDetails?.(nextSection)));
        complete = mostCompleteSnapshot(detailed, complete, { details: true });
      }
    }
    return complete;
  };

  const openBin = () => {
    setBinOpen(true);
    setBinLoading(true);
    setBinError('');
    void Promise.all([
      loadCompleteCollection(),
      loadCollectionLibraries({ collectionId: data.collectionId, includeDeleted: true, fresh: true, accessToken }),
    ]).then(([, allLibraries]) => {
      setBinLibraries(allLibraries.filter((library) => library.deleted_at));
    }).catch((error) => {
      setBinError(error?.message || 'The complete Bin could not be loaded.');
    }).finally(() => setBinLoading(false));
  };

  const exportCompleteBackup = async () => {
    if (exportingBackup) return;
    setExportingBackup(true);
    try {
      exportCollection(await loadCompleteCollection({ details: true }));
      notify('Backup prepared.');
    } catch {
      notify('The complete collection could not be prepared for export.');
    } finally {
      setExportingBackup(false);
    }
  };

  const openRandomPick = (pool, originShelfId = null) => openRandomMedia(pool.filter((item) => !item.optimistic), originShelfId, {
    data, prepareDetails: () => onEnsureSectionDetails?.(section, currentLibrary?.id), openMedia, notify,
  });
  const pickRandom = () => void openRandomPick(randomPool);

  const clearFilters = () => {
    setQuery('');
    setListFilters([]);
    setFormatFilters([]);
    setGenreFilters([]);
    setTypeFilters([]);
    setRatingFilters([]);
    setOwnershipFilters([]);
    setStampFilters([]);
  };

  const clearAdvancedFilters = () => {
    setListFilters([]);
    setFormatFilters([]);
    setGenreFilters([]);
    setTypeFilters([]);
    setRatingFilters([]);
    setOwnershipFilters([]);
    setStampFilters([]);
  };

  const sameShelfOrder = (left, right) => left.length === right.length && left.every((id, index) => id === right[index]);
  const persistShelfOrder = async () => {
    window.clearTimeout(shelfOrderTimerRef.current);
    if (shelfOrderSavingRef.current || !shelfOrderDirtyRef.current) return;
    const ordered = [...latestShelfOrderRef.current];
    shelfOrderDirtyRef.current = false;
    shelfOrderSavingRef.current = true;
    try {
      if (data.mainWatchlist) await reorderMainWatchlist(accessToken, ordered.filter((shelfId) => shelfId !== 'main-priority-watchlist' && !isHomeFeatureShelf(shelfId)));
      else if (currentLibrary?.id) await reorderLibraryShelves(accessToken, currentLibrary.id, ordered);
      else throw new Error('Choose a library before reordering shelves.');
      confirmedShelfOrderRef.current = ordered;
      if (sameShelfOrder(latestShelfOrderRef.current, ordered)) {
        await refresh({ fresh: true });
        notify(data.mainWatchlist ? 'Main Watchlist order saved.' : 'Shelf order saved.');
      } else shelfOrderDirtyRef.current = true;
    } catch {
      if (sameShelfOrder(latestShelfOrderRef.current, ordered)) {
        latestShelfOrderRef.current = [...confirmedShelfOrderRef.current];
        setOptimisticShelfIds([...confirmedShelfOrderRef.current]);
        notify('Shelf order could not be saved. The previous order was restored.');
      } else shelfOrderDirtyRef.current = true;
    } finally {
      shelfOrderSavingRef.current = false;
      if (shelfOrderDirtyRef.current) shelfOrderTimerRef.current = window.setTimeout(() => { void persistShelfOrder(); }, 650);
    }
  };
  const moveShelf = (shelfId, direction) => {
    const ordered = [...latestShelfOrderRef.current];
    const from = ordered.indexOf(shelfId);
    const to = from + direction;
    if (showClubHome && !canMoveShelf(shelves.find((shelf) => shelf.shelf_id === shelfId), direction)) return;
    if (from < 0 || to < 0 || to >= ordered.length) return;
    [ordered[from], ordered[to]] = [ordered[to], ordered[from]];
    latestShelfOrderRef.current = ordered;
    shelfOrderDirtyRef.current = true;
    setOptimisticShelfIds(ordered);
    window.clearTimeout(shelfOrderTimerRef.current);
    shelfOrderTimerRef.current = window.setTimeout(() => { void persistShelfOrder(); }, 650);
  };

  const toggleMainWatchlistShelf = async (shelf, requestedEnabled = !shelf.showInMainWatchlist) => {
    const enabled = requestedEnabled;
    const previousIds = optimisticMainShelfIds;
    setOptimisticMainShelfIds((ids) => enabled ? [...ids, shelf.shelf_id] : ids.filter((id) => id !== shelf.shelf_id));
    try {
      await updateShelf(accessToken, shelf.shelf_id, { show_in_main_watchlist: enabled });
      await refresh({ fresh: true });
      notify(enabled ? `${shelf.name} added to Main Watchlist.` : `${shelf.name} removed from Main Watchlist.`);
    } catch (error) {
      setOptimisticMainShelfIds(previousIds);
      notify('Main Watchlist selection could not be updated. Apply the latest Supabase migration and try again.');
      throw error;
    }
  };

  const enrichCurrentSection = async () => {
    setEnrichingPosters(true);
    try {
      const result = await enrichSectionPosters(accessToken, data.collectionId, section, currentLibrary?.id, { cataloguePreview: canonicalTitlesPreview });
      await refresh({ fresh: true });
      notify(`${result?.enriched || 0} posters added${result?.unmatched ? `; ${result.unmatched} left for review` : ''}${result?.warnings?.length ? ` (${result.warnings.join(', ')})` : ''}.`);
    } catch (error) {
      if (error?.status === 429 && Number.isFinite(error.retryAfter) && error.retryAfter > 0) {
        const now = Date.now();
        setEnrichmentClock(now);
        setPosterRetryUntil(now + error.retryAfter * 1000);
      }
      notify(error?.message || 'Poster enrichment could not run. Check the provider secrets and Edge Function deployment.');
    } finally {
      setEnrichingPosters(false);
    }
  };

  const enrichDetailsInCurrentSection = async () => {
    setEnrichingDetails(true);
    try {
      const result = await enrichSectionDetails(accessToken, data.collectionId, section, currentLibrary?.id, { cataloguePreview: canonicalTitlesPreview });
      await refresh({ fresh: true });
      notify(`${result?.enriched || 0} items enriched${result?.reviewed ? ` from ${result.reviewed} reviewed` : ''}${result?.warnings?.length ? ` (${result.warnings.join(', ')})` : ''}.`);
    } catch (error) {
      if (error?.status === 429 && Number.isFinite(error.retryAfter) && error.retryAfter > 0) {
        const now = Date.now();
        setEnrichmentClock(now);
        setDetailsRetryUntil(now + error.retryAfter * 1000);
      }
      notify(error?.message || 'Detail enrichment could not run. Check the provider secrets and Edge Function deployment.');
    } finally {
      setEnrichingDetails(false);
    }
  };

  const importBackupFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > BACKUP_IMPORT_LIMITS.bytes) {
      notify('That backup is larger than the 25 MB import limit.');
      return;
    }

    try {
      const { backup, shelfCount, mediaCount } = parseCollectionBackup(await file.text());
      if (!window.confirm(`Import ${mediaCount} media items and ${shelfCount} shelves into ${data.collectionTitle}? Matching records will be updated. Current records not included in the backup will remain untouched.`)) return;
      setImportingBackup(true);
      const result = await importCollectionBackup(accessToken, data.collectionId, backup, canonicalIdentityPreview);
      if (result?.ok === false) throw new Error(result.error || 'The backup could not be imported.');
      await refresh({ fresh: true });
      notify(`Backup imported: ${result?.media ?? mediaCount} media items and ${result?.shelves ?? shelfCount} shelves merged.`);
    } catch (error) {
      notify(error?.message ? `Backup import failed: ${error.message}` : 'Backup import failed for an unknown reason.');
    } finally {
      setImportingBackup(false);
    }
  };

  const saveLibrary = async (values) => {
    const payload = {
      name: values.name,
      type: values.type,
      item_term_singular: values.singular,
      item_term_plural: values.plural,
      creator_term: values.creator,
    };
    if (libraryEditor?.id) {
      await updateLibrary(accessToken, libraryEditor.id, payload);
      await onLoadLibrary(libraryEditor.id, { fresh: true });
      setLibraryEditor(null);
      notify(`${values.name} saved.`);
      return;
    }
    const created = await createLibrary(accessToken, { ...payload, collection_id: data.collectionId, is_protected: false });
    const next = created?.[0];
    if (!next?.id) throw new Error('The library was not created.');
    setLibraryEditor(null);
    await onLoadLibrary(next.id, { fresh: true });
    notify(`${next.name} created. Create a shelf before adding ${values.plural.toLocaleLowerCase()}.`);
  };

  const requestLibraryDeletion = () => {
    if (!currentLibrary || currentLibrary.protected) return;
    const shelfCount = (data.mediaShelves || []).filter((shelf) => !shelf.deleted_at && shelf.library_id === currentLibrary.id).length;
    const mediaCount = (data.media || []).filter((item) => item.library_id === currentLibrary.id).length;
    requestConfirmation({
      title: `Move ${currentLibrary.name} to Bin?`,
      message: `${shelfCount} ${shelfCount === 1 ? 'shelf' : 'shelves'} and ${mediaCount} ${mediaCount === 1 ? currentLibrary.singular : currentLibrary.plural} will become unavailable until the library is restored.`,
      confirmLabel: 'Move Library to Bin',
      tone: 'danger',
      optimistic: true,
      onConfirm: async () => {
        await updateLibrary(accessToken, currentLibrary.id, { deleted_at: new Date().toISOString() });
        const fallback = filmLibrary(data.libraries.filter((library) => library.id !== currentLibrary.id));
        if (!fallback) throw new Error('The Film & TV library is unavailable.');
        await onLoadLibrary(fallback.id, { fresh: true });
        notify(`${currentLibrary.name} moved to Bin.`);
      },
    });
  };

  const showClubSections = clubHome && !sectionLoading && !queryLower;
  const { insertion, sections: clubSections } = clubHomeSections(visibleShelves, showClubSections ? {
    activity: clubHome.activityEnabled && (clubHome.activityPreview || clubHome.activity.rows?.length > 0),
    favourites: clubHome.favouritesEnabled,
  } : {});
  const sectionLinks = showClubSections && clubHome.navigation ? clubSectionLinks(visibleShelves, clubSections) : [];
  const homeSections = [...visibleShelves.slice(0, insertion), ...clubSections, ...visibleShelves.slice(insertion)];
  const homeHeroRef = useRef(null);
  return (
    <div className={cls('page media-page', data.mainWatchlist ? 'main-watchlist-page' : 'collection-page')}>
      <div ref={homeHeroRef} className={cls('media-command public-media-command dotted', data.mainWatchlist && 'has-title-control')}>
        <div className={cls('media-command-heading', !data.mainWatchlist && 'collection-library-heading')}>
          {data.shared && <span className="eyebrow">SHARED COLLECTION · READ ONLY</span>}
          {data.mainWatchlist
            ? <div className="wrapped-home-heading"><WatchlistTitle home={showClubHome} title={mainWatchlistTitle} clubs={mainWatchlistClubs} selectedClubId={mainWatchlistClubId} onChange={onMainWatchlistClubChange} />{onOpenWrapped && <div className="wrapped-home-invites"><WrappedInvite onOpen={onOpenWrapped} /></div>}</div>
            : <><h1>{data.collectionTitle || 'The media room'}</h1><div className="library-header-controls" aria-busy={sectionLoading}>
          {(canEdit || isAdmin) && <Button className="shelf-control-button shelf-add-button library-create-button" icon={Plus} onClick={() => setLibraryEditor({ type: currentLibrary?.type || 'other' })}>Create Library</Button>}
          {(canEdit || isAdmin) && currentLibrary && <span className="shelf-action-group shelf-edit-actions library-edit-actions">
            <button type="button" aria-label={`Edit ${currentLibrary.name}`} title={`Edit ${currentLibrary.name}`} onClick={() => setLibraryEditor(currentLibrary)}><Pencil size={15} /></button>
            <button className="delete-shelf" type="button" aria-label={`Move ${currentLibrary.name} to Bin`} disabled={currentLibrary.protected} title={currentLibrary.protected ? 'Default libraries cannot be deleted' : `Move ${currentLibrary.name} to Bin`} onClick={requestLibraryDeletion}><Trash2 size={15} /></button>
          </span>}
          <LibrarySelector libraries={data.libraries || []} selectedLibrary={currentLibrary} onChange={switchLibrary} />
        </div></>}
        </div>

        <div className="media-search-row">
          <label className="media-search"><Search /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={`Search ${sectionLabel.toLowerCase()}…`} /></label>
          <button className={cls('advanced-search-trigger', advancedFilterCount > 0 && 'active')} type="button" onClick={() => { setAdvancedSearchOpen(true); onEnsureSectionDetails?.(section).catch(() => notify('Some detailed filters could not be loaded.')); }}><SlidersHorizontal size={15} /><span>Advanced Search</span>{advancedFilterCount > 0 && <b>{advancedFilterCount}</b>}</button>
          {showClubHome && onOpenWrapped && <WrappedInvite onOpen={onOpenWrapped} compact />}
        </div>

        <div className={cls('media-action-row public-actions', sectionLinks.length > 0 && 'club-home-actions')}>
          <Button className="random-pick" icon={Shuffle} onClick={pickRandom}>{data.mainWatchlist ? 'Pick an item' : `Pick a ${singularLabel}`}</Button>
          {(listFilters.length || ratingFilters.length || ownershipFilters.length || formatFilters.length || genreFilters.length || typeFilters.length || stampFilters.length || query) && (
            <button className="clear-media-filters" type="button" onClick={clearFilters}><SlidersHorizontal size={14} />Clear filters</button>
          )}
          {sectionLinks.length > 0 && <ClubSectionNavigation links={sectionLinks} heroRef={homeHeroRef} headerSlot={homeHeaderSlot} />}
        </div>
      </div>

      {advancedSearchOpen && <AdvancedSearchDialog onClose={() => setAdvancedSearchOpen(false)} onClear={clearAdvancedFilters} filters={<>
        <MultiSelect label="All lists" values={listFilters} options={shelves.map((shelf) => [shelf.shelf_id, data.mainWatchlist ? <span className="owned-list-option"><small>{shelf.ownerName}</small><b>{shelf.name}</b></span> : shelf.name])} onChange={setListFilters} />
        {section === 'screen' && !data.mainWatchlist && <MultiSelect label="Film & TV" values={typeFilters} options={sectionTypes} onChange={setTypeFilters} />}
        {data.mainWatchlist && <MultiSelect label="Interest" values={stampFilters} options={['1', '2', '3', '4'].map((count) => [count, count === '1' ? '1 Stamp' : count === '4' ? '4+ People' : `${count} People`])} onChange={setStampFilters} />}
        <MultiSelect label="Rating" values={ratingFilters} options={STAR_RATING_STEPS.map((rating) => [String(rating), `${rating} ${rating === 1 ? 'star' : 'stars'}`])} onChange={setRatingFilters} />
        <MultiSelect label="Ownership" values={ownershipFilters} options={OWNERSHIP_FILTER_OPTIONS} onChange={setOwnershipFilters} />
        <MultiSelect label={section === 'game' ? 'All platforms' : 'All formats'} values={formatFilters} options={formats.map((value) => [value, value])} onChange={setFormatFilters} />
        <MultiSelect label="All genres" values={genreFilters} options={genres.map((value) => [value, value])} onChange={setGenreFilters} />
      </>} />}

      {!sectionLoading && queryLower && <SearchResultsSection items={searchResults} onOpen={openMedia} canRate={canEdit} onRate={onStarRatingChange} canReact={canReact} currentUserId={currentUserId} onReaction={onReaction} />}

      {sectionLoading && <SectionLoadingState branded={data.mainWatchlist} label={homeNavLabel} />}

      <div className={cls('dynamic-shelves', queryLower && 'has-search-results', sectionLoading && 'is-loading')}>
        {homeSections.map((shelf, index) => {
          if (shelf === CLUB_ACTIVITY) return <ClubActivity key={[CLUB_ACTIVITY.id, clubHome.id, accessToken, clubHome.activityPreview].join(':')}
            activity={clubHome.activity} viewerId={currentUserId} accessToken={accessToken} notesAvailable={clubHome.notesAvailable}
            onOpen={(media, activityType) => openClubMedia(media, 'activity', activityType)} Poster={ProgressivePoster} posterUrl={cardPosterUrl} />;
          if (shelf === CLUB_FAVOURITES) return <ClubFavourites key={[CLUB_FAVOURITES.id, clubHome.id, accessToken, clubHome.favouritesPreview, clubHome.identityPreview].join(':')}
            scope={{ clubId: clubHome.id, token: accessToken, preview: clubHome.favouritesPreview, identityPreview: clubHome.identityPreview }}
            favourites={clubHome.favourites} day={clubHome.day} viewerId={currentUserId}
            onOpen={(media) => openClubMedia(media, 'favourites')} Poster={ProgressivePoster} posterUrl={cardPosterUrl}
            renderChoice={(media, selected, choose) => <MediaCard item={{
              ...clubMediaItem(media), likes: media.loved ? [{ id: currentUserId, display_name: 'you' }] : [],
              reactionControl: { currentUserId },
            }} selected={selected} onClick={choose} readOnlyReactions />} />;
          const arrangeItems = arrangeItemsByShelf.get(shelf.shelf_id) || [];
          const shelfItems = contentItemsByShelf.get(shelf.shelf_id) || [];
          if (!shelfItems.length && queryLower) return null;
          return <MediaShelf key={shelf.shelf_id} openingPosterSlots={index === 0 && prioritizeOpeningArt ? openingPosterSlots : 0} shelf={{ ...shelf, showInMainWatchlist: optimisticMainShelfIds.includes(shelf.shelf_id) }} items={shelfItems} arrangeItems={arrangeItems} onOpen={(itemId) => openMedia(itemId, shelf.shelf_id)} onRandomOpen={() => openRandomPick(shelfItems, shelf.shelf_id)} canEdit={canEdit && !shelf.virtual} canAdd={(canEdit || shelf.canCollaborate) && !shelf.virtual} canCopy={Boolean(!canEdit && !data.mainWatchlist && currentUserId && ownCollection && data.ownerId !== currentUserId)} onCopy={() => setShelfTransfer({ mode: 'copy-visitor', shelf, itemCount: arrangeItems.length })} canRate={canEdit} onRate={onStarRatingChange} canReorderShelf={canReorderShelves && !shelf.virtual && (!showClubHome || canMoveShelf(shelf, -1) || canMoveShelf(shelf, 1))} canRemoveMirror={Boolean(data.mainWatchlist && isAdmin && !shelf.virtual)} onRemoveMirror={() => requestConfirmation({ title: 'Remove shelf from Main Watchlist?', message: `${shelf.name} will remain untouched in its owner’s collection.`, confirmLabel: 'Remove from Main', onConfirm: async () => { await updateShelf(accessToken, shelf.shelf_id, { show_in_main_watchlist: false }); await refresh({ fresh: true }); notify(`${shelf.name} removed from Main Watchlist.`); } })} canMoveUp={canMoveShelf(shelf, -1)} canMoveDown={canMoveShelf(shelf, 1)} onMoveShelf={(direction) => moveShelf(shelf.shelf_id, direction)} onAdd={() => { setAddToShelfIds([shelf.shelf_id]); setAddingMedia(true); }} onReorder={async (ordered, dateOrder) => { try { await reorderShelfMedia(accessToken, shelf.shelf_id, ordered, shelf.datedItems || shelf.dateOrder === 'earliest' || shelf.dateOrder === 'recent' ? dateOrder : undefined); if (shelf.datedItems) await onInvalidateLibrary?.(shelf.library_id, data.collectionId); notify('Item order saved.'); void refresh({ fresh: true }).catch(() => notify('The order was saved, but the latest collection could not be refreshed. Reload to see the saved order everywhere.')); } catch (error) { notify(error?.message ? `Item order could not be saved: ${error.message}` : 'Item order could not be saved.'); throw error; } }} onRename={(editorActions) => setShelfEditor({ ...shelf, ...editorActions, canCurateMain, showInMainWatchlist: optimisticMainShelfIds.includes(shelf.shelf_id), onToggleMain: (enabled) => toggleMainWatchlistShelf({ ...shelf, showInMainWatchlist: optimisticMainShelfIds.includes(shelf.shelf_id) }, enabled) })} onDelete={() => requestConfirmation({ title: `Move ${shelf.name} to Bin?`, message: 'The shelf can be restored later and its media items will remain in the collection.', confirmLabel: 'Move to Bin', tone: 'danger', optimistic: true, onConfirm: async () => { setOptimisticDeletedShelfIds((ids) => [...ids, shelf.shelf_id]); try { const updated = await updateShelf(accessToken, shelf.shelf_id, { deleted_at: new Date().toISOString() }); if (!updated?.some((row) => row.id === shelf.shelf_id && row.deleted_at)) throw new Error('Supabase did not move the shelf to the Bin.'); await refresh({ fresh: true }); notify(`${shelf.name} moved to Bin.`); } catch (error) { setOptimisticDeletedShelfIds((ids) => ids.filter((id) => id !== shelf.shelf_id)); notify('The shelf could not be moved to Bin.'); throw error; } } })} />;
        })}
      </div>

      {sectionError && <section className="library-load-error" role="alert"><span><strong>{loadView === 'content-error' ? `${currentLibrary?.name || 'This library'} could not refresh` : `${currentLibrary?.name || 'This library'} could not be loaded`}</strong><small>{sectionError}</small></span><button type="button" onClick={() => onRetryLibrary?.().catch(() => undefined)}>Try again</button></section>}
      {loadView === 'empty' && !data.mainWatchlist && <Empty>{canEdit ? `Create a shelf in ${currentLibrary?.name || 'this library'} before adding ${currentLibrary?.plural?.toLocaleLowerCase() || 'items'}.` : `${currentLibrary?.name || 'This library'} has no shelves yet.`}</Empty>}
      {!sectionLoading && shelves.length > 0 && !randomPool.length && <Empty>No {currentLibrary?.plural?.toLocaleLowerCase() || 'media'} match those filters.</Empty>}
      {!sectionLoading && !data.mainWatchlist && (canEdit || isAdmin) && <section className="collection-tools">
        <div className="collection-tools-intro"><span className="eyebrow">COLLECTION TOOLS</span><p>{canEdit ? 'Manage this section without cluttering the shelves.' : 'Administrative backup and artwork tools.'}</p></div>
        <div className="collection-tool-actions">
          {canEdit && <Button className="quiet-button create-shelf-button" icon={Plus} onClick={() => setCreatingShelf(true)}>Create Shelf</Button>}
          {section !== 'other' && <Button className="quiet-button" icon={RotateCw} disabled={enrichingPosters || posterRetryAfter > 0} onClick={enrichCurrentSection}>{enrichingPosters ? 'Finding posters…' : posterRetryAfter ? `Find posters in ${formatEnrichmentCooldown(posterRetryAfter)}` : 'Find posters'}</Button>}
          {section !== 'other' && <Button className="quiet-button" icon={Search} disabled={enrichingDetails || detailsRetryAfter > 0} onClick={enrichDetailsInCurrentSection}>{enrichingDetails ? 'Enriching details…' : detailsRetryAfter ? `Enrich details in ${formatEnrichmentCooldown(detailsRetryAfter)}` : 'Enrich details'}</Button>}
          <Button className="quiet-button" icon={Download} disabled={exportingBackup} onClick={exportCompleteBackup}>{exportingBackup ? 'Preparing backupâ€¦' : 'Export backup'}</Button>
          {canEdit && <><input ref={backupInputRef} hidden type="file" accept=".json,application/json" onChange={importBackupFile} /><Button className="quiet-button" icon={Upload} disabled={importingBackup} onClick={() => backupInputRef.current?.click()}>{importingBackup ? 'Importing backup…' : 'Import backup'}</Button></>}
          {canEdit && <Button className="quiet-button bin-button" icon={Trash2} onClick={openBin}>Bin{binCount ? ` (${binCount})` : ''}</Button>}
          {canEdit && section === 'screen' && <><Button className="quiet-button" icon={Plus} onClick={() => setBulkImportType('film')}>Bulk Import {bulkImportTerminology('film', currentLibrary).heading}</Button><Button className="quiet-button" icon={Plus} onClick={() => setBulkImportType('television')}>Bulk Import {bulkImportTerminology('television', currentLibrary).heading}</Button></>}
          {canEdit && section === 'book' && <Button className="quiet-button" icon={Plus} onClick={() => setBulkImportType('book')}>Bulk Import {bulkImportTerminology('book', currentLibrary).heading}</Button>}
          {canEdit && section === 'game' && <Button className="quiet-button" icon={Plus} onClick={() => setBulkImportType('game')}>Bulk Import {bulkImportTerminology('game', currentLibrary).heading}</Button>}
        </div>
      </section>}
      {creatingShelf && <CreateShelfDialog section={section} terminology={currentLibrary} onClose={() => setCreatingShelf(false)} onSave={async (values) => {
        if (creatingShelfRequestRef.current) return;
        creatingShelfRequestRef.current = true;
        try {
          const created = await createShelfInLibrary(accessToken, data.collectionId, currentLibrary, values, shelves.at(-1)?.position);
          const row = created?.[0];
          if (!row?.id) throw new Error('The shelf was not created.');
          const createdShelf = {
            shelf_id: row.id,
            library_id: row.library_id,
            name: row.name,
            subtitle: row.subtitle || '',
            numbered: Boolean(row.is_numbered),
            datedItems: Boolean(row.is_dated),
            queueList: Boolean(row.is_queue_list),
            readingList: Boolean(row.is_queue_list),
            section: row.section,
            position: row.position,
            deleted_at: row.deleted_at || null,
            required: Boolean(row.is_required),
            showInMainWatchlist: Boolean(row.show_in_main_watchlist),
            mainWatchlistPosition: row.main_watchlist_position ?? row.position,
          };
          onDataChange({
            ...data,
            loadedLibraries: [...new Set([...(data.loadedLibraries || []), currentLibrary.id])],
            mediaShelves: [...(data.mediaShelves || []).filter((shelf) => shelf.shelf_id !== row.id), createdShelf],
          });
          setCreatingShelf(false);
          try {
            await onLoadLibrary(currentLibrary.id, { fresh: true });
            notify('Shelf created.');
          } catch {
            notify('Shelf created and kept visible. The latest library data could not be reloaded yet.');
          }
        } catch (error) {
          notify(error?.code === '23505'
            ? 'That shelf could not be created. Names must be unique within this library.'
            : 'The shelf could not be created. Please try again.');
          throw error;
        } finally {
          creatingShelfRequestRef.current = false;
        }
      }} />}
      {(retryReady || (addingMedia && (canEdit || collaborativeAddShelf))) && currentLibrary && <AddMediaDialog
        key={retryAddition?.id || 'add-item'}
        accessToken={accessToken} section={currentLibrary.type} terminology={currentLibrary}
        shelves={addMediaShelves} initialShelfIds={initialAddShelfIds} initialDraft={retryAddition?.draft}
        fixedShelf={Boolean(collaborativeAddShelf)}
        loggingAvailable={canEdit && activityCanRecord} activityPreview={activityPreview}
        canonicalTitlesAvailable={canonicalTitlesAvailable} canonicalTitlesPreview={canonicalTitlesPreview}
        shelvesError={!canEdit && !collaborativeAddShelf ? 'You no longer have access to the destination shelf.' : ''}
        onClose={closeAddItem} onSave={(item, shelfIds, priorityWatch, draft) => {
          closeAddItem();
          return onAddMedia({
            item: { ...item, type: currentLibrary.type === 'other' ? 'other' : item.type },
            draft: { ...draft, shelfIds, priorityWatch }, collectionId: data.collectionId, library: currentLibrary,
            shelves: addMediaShelves, collaborativeShelfId: collaborativeAddShelf?.shelf_id, retryId: retryAddition?.id,
          });
        }} />}
      {binOpen && <CollectionBinDrawer
        loading={binLoading}
        error={binError}
        onRetry={openBin}
        libraries={binLibraries}
        media={deletedMedia}
        shelves={deletedShelves}
        libraryName={(libraryId) => (data.libraries || []).find((library) => library.id === libraryId)?.name || binLibraries.find((library) => library.id === libraryId)?.name || 'Library'}
        onClose={() => setBinOpen(false)}
        onError={notify}
        onRestoreLibrary={async (library) => {
          await updateLibrary(accessToken, library.id, { deleted_at: null });
          setBinLibraries((rows) => rows.filter((row) => row.id !== library.id));
          await onLoadLibrary(library.id, { fresh: true });
          setBinOpen(false);
          notify(`${library.name} restored from Bin.`);
        }}
        onDeleteLibrary={async (library) => {
          if (library.protected) throw new Error('Default libraries cannot be permanently deleted.');
          const { shelfCount, itemCount } = await loadLibraryDeletionImpact({ libraryId: library.id, accessToken });
          requestConfirmation({
            title: `Permanently delete ${library.name}?`,
            message: `${library.name} contains ${shelfCount} ${shelfCount === 1 ? 'shelf' : 'shelves'} and ${itemCount} ${itemCount === 1 ? library.singular : library.plural}. The library and all of these nested records will be deleted. This cannot be undone.`,
            confirmLabel: 'Delete Library Permanently',
            tone: 'danger',
            optimistic: true,
            onConfirm: async () => {
              const previousData = data;
              const previousLibraries = binLibraries;
              const optimisticData = {
                ...data,
                libraries: (data.libraries || []).filter((row) => row.id !== library.id),
                mediaShelves: (data.mediaShelves || []).filter((row) => row.library_id !== library.id),
                media: (data.media || []).filter((row) => row.library_id !== library.id),
                loadedLibraries: (data.loadedLibraries || []).filter((id) => id !== library.id),
              };
              setBinLibraries((rows) => rows.filter((row) => row.id !== library.id));
              onDataChange(optimisticData);
              onInvalidateLibrary?.(library.id);
              try {
                const deleted = await permanentlyDeleteLibrary(accessToken, library.id);
                if (!deleted?.[0] || deleted[0].library_id !== library.id) throw new Error('Supabase did not delete the library.');
                notify(`${library.name} and its nested records were permanently deleted.`);
              } catch (error) {
                setBinLibraries(previousLibraries);
                onDataChange(previousData);
                notify(error?.message
                  ? `${library.name} could not be deleted: ${error.message} It remains in the Bin.`
                  : `${library.name} could not be deleted. It remains in the Bin.`);
                throw error;
              }
            },
          });
        }}
        onOpenMedia={(itemId) => { setBinOpen(false); openMedia(itemId); }}
        onRestoreMedia={async (item) => { await setMediaDeleted(accessToken, item.database_id, false); await onLoadLibrary(item.library_id, { fresh: true, select: false }); notify(`${item.title} restored from Bin.`); }}
        onDeleteMedia={(item) => requestConfirmation({ title: `Permanently delete ${item.title}?`, message: 'This cannot be undone.', confirmLabel: 'Delete Permanently', tone: 'danger', optimistic: true, onConfirm: async () => { const previousData = data; const optimisticData = { ...data, media: data.media.filter((row) => row.database_id !== item.database_id) }; onDataChange(optimisticData); try { const deleted = await permanentlyDeleteMedia(accessToken, item.database_id); if (!deleted?.length) throw new Error('Supabase did not delete the media item.'); notify(`${item.title} permanently deleted.`); } catch (error) { onDataChange(previousData); notify(`${item.title} could not be deleted. It has been restored to the Bin.`); throw error; } } })}
        onRestoreShelf={async (shelf) => { const restored = await updateShelf(accessToken, shelf.shelf_id, { deleted_at: null }); if (!restored?.some((row) => row.id === shelf.shelf_id && !row.deleted_at)) throw new Error('Supabase did not restore the shelf.'); setOptimisticDeletedShelfIds((ids) => ids.filter((id) => id !== shelf.shelf_id)); await onLoadLibrary(shelf.library_id, { fresh: true, select: false }); notify(`${shelf.name} restored from Bin.`); }}
        onDeleteShelf={(shelf) => requestConfirmation({ title: `Permanently delete ${shelf.name}?`, message: 'The shelf cannot be restored after this. Its media items will remain in the collection.', confirmLabel: 'Delete Permanently', tone: 'danger', optimistic: true, onConfirm: async () => { const previousData = data; const optimisticData = { ...data, mediaShelves: data.mediaShelves.filter((row) => row.shelf_id !== shelf.shelf_id) }; onDataChange(optimisticData); try { const deleted = await deleteShelf(accessToken, shelf.shelf_id); if (!deleted?.length) throw new Error('Supabase did not delete the shelf.'); notify(`${shelf.name} permanently deleted.`); } catch (error) { onDataChange(previousData); notify(`${shelf.name} could not be deleted. It has been restored to the Bin.`); throw error; } } })}
      />}
      {shelfEditor && <ShelfEditDialog shelf={shelfEditor} collaborationCandidates={collaborationCandidates} onCollaborationChange={async (userId, enabled) => {
        const shelfId = shelfEditor.shelf_id;
        const previousIds = shelfEditor.collaboratorIds || [];
        const nextIds = enabled ? unique([...previousIds, userId]) : previousIds.filter((id) => id !== userId);
        setShelfEditor((current) => current ? { ...current, collaboratorIds: nextIds, collaborative: nextIds.length > 0 } : current);
        setOptimisticShelfDetails((current) => ({ ...current, [shelfId]: { ...(current[shelfId] || {}), collaboratorIds: nextIds, collaborative: nextIds.length > 0 } }));
        try {
          await setShelfCollaborator(accessToken, shelfId, userId, enabled);
          await onLoadLibrary(currentLibrary.id, { fresh: true });
          notify(enabled ? 'Collaboration invitation sent.' : 'Collaboration access revoked.');
        } catch (collaborationError) {
          setShelfEditor((current) => current ? { ...current, collaboratorIds: previousIds, collaborative: previousIds.length > 0 } : current);
          setOptimisticShelfDetails((current) => ({ ...current, [shelfId]: { ...(current[shelfId] || {}), collaboratorIds: previousIds, collaborative: previousIds.length > 0 } }));
          notify(collaborationError?.message || 'Collaboration access could not be changed.');
          throw collaborationError;
        }
      }} canArrange={shelfEditor.canArrange} onArrange={() => { const openArrange = shelfEditor.onArrange; setShelfEditor(null); openArrange?.(); }} canCurateMain={shelfEditor.canCurateMain} onToggleMain={shelfEditor.onToggleMain} canTransfer={Boolean((data.libraries || []).some((library) => library.type === currentLibrary?.type))} onTransfer={(mode) => { const transferShelf = shelfEditor; setShelfEditor(null); setShelfTransfer({ mode, shelf: transferShelf, itemCount: (data.media || []).filter((item) => !item.deleted_at && item.lists?.includes(transferShelf.shelf_id)).length }); }} onClose={() => setShelfEditor(null)} onSave={(changes) => { const shelfId = shelfEditor.shelf_id; setOptimisticShelfDetails((current) => ({ ...current, [shelfId]: { ...(current[shelfId] || {}), ...changes, queueList: changes.is_queue_list ?? shelfEditor.queueList, numbered: changes.is_numbered ?? shelfEditor.numbered, datedItems: changes.is_dated ?? shelfEditor.datedItems } })); updateShelf(accessToken, shelfId, changes).then(async () => { await refresh({ fresh: true }); notify('Shelf saved.'); }).catch(() => { setOptimisticShelfDetails((current) => { const next = { ...current }; delete next[shelfId]; return next; }); notify('The shelf could not be saved. Previous details restored.'); }); }} />}
      {shelfTransfer && <ShelfTransferDialog transfer={shelfTransfer} sourceLibrary={currentLibrary} sourceOwnerName={sourceOwnerName} ownerData={shelfTransfer.mode === 'copy-visitor' ? null : data} loadDestinations={loadCopyDestinations} ownCollection={ownCollection} onClose={() => setShelfTransfer(null)} onConfirm={async ({ mode, shelf, destinationLibraryId, name }) => {
        const sourceLibraryId = currentLibrary?.id;
        const result = mode === 'move'
          ? await moveShelfToLibrary(accessToken, shelf.shelf_id, destinationLibraryId)
          : await copyShelfToLibrary(accessToken, shelf.shelf_id, destinationLibraryId, name, shareToken || null);
        if (mode === 'copy-visitor') {
          notify(`${name} copied to your collection.`);
          return result;
        }
        setShelfTransfer(null);
        if (mode === 'move') {
          onInvalidateLibrary?.(result.library_id);
          if (sourceLibraryId) await onLoadLibrary(sourceLibraryId, { fresh: true, select: false });
          notify(`${shelf.name} moved.`);
          return result;
        }
        if (sourceLibraryId && sourceLibraryId !== result.library_id) {
          await onLoadLibrary(sourceLibraryId, { fresh: true, select: false });
        }
        await onLoadLibrary(result.library_id, { fresh: true });
        window.setTimeout(() => document.getElementById(`shelf-${result.shelf_id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
        notify(`${name} copied.`);
        return result;
      }} onViewResult={onViewCopiedShelf} />}
      {bulkImportType && <BulkImportDialog type={bulkImportType} terminology={currentLibrary} shelves={shelves} onClose={() => setBulkImportType(null)} onImport={(shelfIds, rows) => {
        const temporaryBatch = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const temporaryItems = rows.map((item, index) => ({ ...item, year: null, item_id: `bulk-${temporaryBatch}-${index}`, database_id: `bulk-${temporaryBatch}-${index}`, lists: shelfIds, list_positions: Object.fromEntries(shelfIds.map((id) => [id, shelfInsertionPosition(shelves.find((shelf) => shelf.shelf_id === id), itemPlacement) - rows.length + index])), interests: [], optimistic: true, created_at: new Date().toISOString() }));
        setOptimisticMediaItems((current) => [...current, ...temporaryItems]);
        setBulkImportType(null);
        bulkImportMedia(accessToken, data.collectionId, shelfIds, section, rows, placementPreview).then(async (result) => {
          await refresh({ fresh: true });
          setOptimisticMediaItems((current) => current.filter((item) => !String(item.database_id).startsWith(`bulk-${temporaryBatch}-`)));
          notify(`${result?.imported || 0} imported${result?.skipped ? `; ${result.skipped} duplicates skipped` : ''}.`);
        }).catch(() => {
          setOptimisticMediaItems((current) => current.filter((item) => !String(item.database_id).startsWith(`bulk-${temporaryBatch}-`)));
          notify('The items could not be imported. Apply the latest Supabase migration and try again.');
        });
      }} />}
      {libraryEditor && <LibraryEditorDialog library={libraryEditor.id ? libraryEditor : null} initialType={libraryEditor.type} libraries={data.libraries || []} hasHistory={Boolean(libraryEditor.id && ((data.mediaShelves || []).some((shelf) => shelf.library_id === libraryEditor.id) || (data.media || []).some((item) => item.library_id === libraryEditor.id)))} onClose={() => setLibraryEditor(null)} onSave={saveLibrary} onSaveOrder={onSaveLibraryOrder} />}
    </div>
  );
}

function SearchResultsSection({ items, onOpen, canRate, onRate }) {
  return <section className="media-search-results" aria-live="polite">
    <div className="search-results-heading">
      <span><span className="eyebrow">CURRENT SEARCH</span><h2>Search Results <b>{items.length}</b></h2></span>
    </div>
    {items.length > 0
      ? <div className="search-results-grid">{items.map((item) => <MediaCard key={item.database_id || item.item_id} item={item} onClick={() => !item.optimistic && onOpen(item.item_id)} canRate={canRate && !item.optimistic} onRate={(starRating) => onRate(item.database_id, starRating)} />)}</div>
      : <Empty>No media matches those filters.</Empty>}
  </section>;
}

const REACTION_WRAP_RELEASE_PX = 4;

function shelfNeedsUniformReactionWrap(shelfElement, currentlyWrapped = false) {
  return [...shelfElement.querySelectorAll('.media-card-rating-row')].some((row) => {
    const stars = row.querySelector('.star-rating');
    const reactions = row.querySelector('.reaction-controls');
    if (!stars || !reactions) return false;
    const rowStyles = window.getComputedStyle(row);
    const inlineGap = Number.parseFloat(rowStyles.getPropertyValue('--reaction-inline-gap')) || 0;
    const starWidth = stars.getBoundingClientRect().width;
    const reactionWidth = Math.max(reactions.scrollWidth, reactions.getBoundingClientRect().width);
    const releaseClearance = currentlyWrapped ? REACTION_WRAP_RELEASE_PX : -0.5;
    return starWidth + reactionWidth + inlineGap > row.clientWidth - releaseClearance;
  });
}

const ShelfPosterSegment = memo(function ShelfPosterSegment({
  rows, segmentIndex, divided, renderSegment, numbered, datedItems, eagerPoster, canRate, actions, openingPosterSlots, seasonal, animationShelf, virtual,
}) {
  return <div
    className={cls('poster-segment', divided && 'has-divider', !renderSegment && 'is-deferred')}
    aria-hidden={!renderSegment || undefined}
  >
    {renderSegment && rows.map((row, rowIndex) => row.length > 0 && (
      <div className="poster-set-row" data-set={segmentIndex * 2 + rowIndex + 1} key={rowIndex}
        style={virtual ? { '--set-columns': row.length } : undefined}>
        {row.map((item, itemIndex) => <MediaCard
          key={item.item_id}
          item={item}
          shelfRank={numbered ? segmentIndex * 14 + rowIndex * 7 + itemIndex + 1 : null}
          showLoggedDate={datedItems}
          seasonal={seasonal}
          watchlisted={seasonal && item.seasonalWatchlisted}
          audience={animationShelf ? item.animationAudience : null}
          eagerPoster={eagerPoster}
          prioritizePoster={itemIndex < openingPosterSlots}
          onClick={(event) => {
            if (item.optimistic) return;
            if (virtual) {
              const trigger = event.target.closest('button') || event.currentTarget.querySelector('.media-card-open');
              actions.current.onOpen(item, trigger);
            } else actions.current.onOpen(item.item_id);
          }}
          readOnlyReactions={virtual}
          canRate={canRate && !item.optimistic}
          onRate={(starRating) => actions.current.onRate(item.database_id, starRating)}
        />)}
      </div>
    ))}
  </div>;
});

function MediaShelf({ shelf, items, arrangeItems = items, openingPosterSlots = 0, onOpen, onRandomOpen, canEdit, canAdd = canEdit, canCopy, onCopy, canRate, onRate, canReorderShelf, canRemoveMirror, onRemoveMirror, canMoveUp, canMoveDown, onMoveShelf, onAdd, onReorder, onRename, onDelete, virtual = false, titleActions }) {
  const shelfRef = useRef(null);
  const trackRef = useRef(null);
  const posterActions = useRef(null);
  useLayoutEffect(() => {
    // Memoized rows can still use current committed callbacks for edits and opening.
    posterActions.current = { onOpen, onRate };
  }, [onOpen, onRate]);
  const [displayItems, setDisplayItems] = useState(items);
  const [arranging, setArranging] = useState(false);
  const [currentSegment, setCurrentSegment] = useState(0);
  const [mobileShelfPaging, setMobileShelfPaging] = useState(false);
  const [mobilePager, setMobilePager] = useState({ previous: false, next: false });
  const mobileScrollEnd = useRef(0);
  const [eagerPosters, setEagerPosters] = useState(false);
  const [uniformReactionWrap, setUniformReactionWrap] = useState(false);
  const serverOrderKey = items.map((item) => `${item.database_id}:${item.updated_at || ''}:${item.logged_on ?? ''}:${item.star_rating ?? ''}:${item.starRatingPending}:${item.list_positions?.[shelf.shelf_id] ?? ''}:${item.demandCount ?? ''}:${item.seasonalWatchlisted ?? ''}:${item.seasonalCollectionOwner ?? ''}:${item.seasonalStarRating ?? ''}:${item.animationAudience ?? ''}:${item.owned ?? ''}:${(item.watchlistedBy || []).map((person) => person.id).sort().join(',')}:${(item.interests || []).map((person) => person.id || person.username).sort().join(',')}:${(item.likes || []).map((person) => person.id).sort().join(',')}:${(item.priorities || []).map((person) => person.id).sort().join(',')}`).join('|');
  useEffect(() => { setDisplayItems(items); }, [serverOrderKey]);
  const displaySegments = useMemo(() => pairedShelfSegments(displayItems), [displayItems]);
  const segmentCount = displaySegments.length;
  useEffect(() => { setCurrentSegment((segment) => Math.min(segment, Math.max(segmentCount - 1, 0))); }, [segmentCount]);
  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 580px)');
    const synchronizeMode = () => setMobileShelfPaging(mediaQuery.matches);
    synchronizeMode();
    mediaQuery.addEventListener?.('change', synchronizeMode);
    return () => mediaQuery.removeEventListener?.('change', synchronizeMode);
  }, []);
  const syncMobilePager = (left) => {
    const previous = left > 2;
    const next = mobileScrollEnd.current - left > 2;
    setMobilePager((current) => current.previous === previous && current.next === next ? current : { previous, next });
  };
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!mobileShelfPaging || !track) return;
    const measure = () => {
      // The last segment can have unused poster slots. Stop at the last
      // occupied column instead of offering an arrow into that empty space.
      const lastCards = track.lastElementChild?.querySelectorAll('.poster-set-row > .media-card:last-child') || [];
      const trackBounds = track.getBoundingClientRect();
      const lastCardRight = Math.max(trackBounds.left, ...Array.from(lastCards, (card) => card.getBoundingClientRect().right));
      mobileScrollEnd.current = lastCards.length ? Math.max(0, Math.min(
        track.scrollWidth - track.clientWidth,
        track.scrollLeft + lastCardRight - trackBounds.right + 2,
      )) : 0;
      syncMobilePager(track.scrollLeft);
    };
    let observer;
    const start = () => {
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      observer = new ResizeObserver(measure);
      observer.observe(track);
    };
    const stopWatching = observeNearbyPoster(track, start);
    if (!stopWatching) start();
    return () => { stopWatching?.(); observer?.disconnect(); };
  }, [mobileShelfPaging, displayItems.length]);
  useLayoutEffect(() => {
    const bounds = shelfRef.current?.getBoundingClientRect();
    setEagerPosters(Boolean(bounds && bounds.top < window.innerHeight * 1.15 && bounds.bottom > 0));
  }, [shelf.shelf_id]);
  useLayoutEffect(() => {
    const shelfElement = shelfRef.current;
    if (!shelfElement) return undefined;
    // Reading cards on every shelf would force layout for shelves the browser
    // could otherwise skip. Keep the existing wrap rule for nearby shelves.
    let resizeObserver;
    const measure = () => {
      const synchronizeReactionRows = () => setUniformReactionWrap((currentlyWrapped) => shelfNeedsUniformReactionWrap(shelfElement, currentlyWrapped));
      synchronizeReactionRows();
      if (typeof ResizeObserver === 'undefined') return;
      resizeObserver = new ResizeObserver(synchronizeReactionRows);
      resizeObserver.observe(shelfElement);
      shelfElement.querySelectorAll('.reaction-controls').forEach((controls) => resizeObserver.observe(controls));
    };
    const stopWatching = observeNearbyPoster(shelfElement, measure);
    if (!stopWatching) measure();
    return () => {
      stopWatching?.();
      resizeObserver?.disconnect();
    };
  }, [serverOrderKey, displayItems]);
  const scrollSegment = (direction) => {
    const track = trackRef.current;
    if (!track) return;
    if (mobileShelfPaging) {
      const step = Math.max(1, track.clientWidth - 24);
      const left = Math.max(0, Math.min(track.scrollLeft + direction * step, mobileScrollEnd.current));
      track.scrollTo({ left });
      return;
    }
    const nextSegment = Math.max(0, Math.min(currentSegment + direction, Math.max(segmentCount - 1, 0)));
    setCurrentSegment(nextSegment);
    const segment = track.querySelector('.poster-segment');
    track.scrollTo({ left: nextSegment * ((segment?.offsetWidth || track.clientWidth) + 24) });
  };
  const moveShelfWithViewport = (direction) => {
    const previousTop = shelfRef.current?.getBoundingClientRect().top;
    Promise.resolve(onMoveShelf(direction)).catch(() => {});
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const nextTop = shelfRef.current?.getBoundingClientRect().top;
      if (Number.isFinite(previousTop) && Number.isFinite(nextTop)) window.scrollBy({ top: nextTop - previousTop, behavior: 'auto' });
    }));
  };
  const pagerOnlyActions = !canRemoveMirror && !canEdit && !canAdd && !canReorderShelf;
  const previousEnabled = mobileShelfPaging ? mobilePager.previous : currentSegment > 0;
  const nextEnabled = mobileShelfPaging ? mobilePager.next : currentSegment < segmentCount - 1;
  const isMainWatchlist = shelf.shelf_id === 'main-priority-watchlist';
  const isChristmasShelf = shelf.shelf_id === CHRISTMAS.id;
  const displayName = mobileShelfPaging && isMainWatchlist ? 'Watchlist'
    : mobileShelfPaging && isChristmasShelf ? 'Christmas' : shelf.name;
  const displaySubtitle = mobileShelfPaging && isMainWatchlist ? ''
    : mobileShelfPaging && isChristmasShelf ? shelf.subtitle?.replace(/^Christmas\s*·\s*/, '') : shelf.subtitle;
  const canArrange = canEdit && (shelf.datedItems || arrangeItems.length > 1);
  return <section id={`shelf-${shelf.shelf_id}`} ref={shelfRef} className={cls('media-shelf fixed-set-shelf', (shelf.ownerName || shelf.clubHomeMember || shelf.seasonal || (mobileShelfPaging && isMainWatchlist)) && 'main-watchlist-shelf', isChristmasShelf && 'christmas-shelf', shelf.motif && 'featured-shelf', uniformReactionWrap && 'uniform-reaction-wrap')} style={shelf.motif ? { '--shelf-accent': shelf.colour } : undefined}>
    {shelf.motif && <div className="featured-shelf-trim" aria-hidden="true"><span>{shelf.motif}</span></div>}
    <div className="shelf-head">
      <div className="shelf-title"><span className="shelf-heading-copy">{shelf.ownerName && <small>{shelf.ownerName}</small>}<h2>{displayName}<span>{items.length}</span></h2>{displaySubtitle && <p className="shelf-subtitle">{displaySubtitle}</p>}{shelf.collaborative && <small className="collaborative-shelf-label"><Users size={12} />Collaborative shelf</small>}</span></div>
      <div className={cls('shelf-actions', pagerOnlyActions && 'pager-only')}>
        <span className="shelf-mobile-top-row">
          <span className="shelf-action-group shelf-edit-actions">{canEdit && <button aria-label={`Edit ${shelf.name}`} onClick={() => onRename({ canArrange, onArrange: () => setArranging(true) })}><Pencil size={15} /></button>}{canEdit && !shelf.required && <button className="delete-shelf" aria-label={`Move ${shelf.name} to Bin`} onClick={onDelete}><Trash2 size={15} /></button>}{canCopy && <button className="copy-foreign-shelf" aria-label={`Copy ${shelf.name} to your collection`} title="Copy shelf" onClick={onCopy}><Copy size={15} /><span>Copy shelf</span></button>}</span>
          <span className="shelf-action-group shelf-order-actions">{canReorderShelf && <button aria-label={`Move ${shelf.name} up`} title="Move shelf up" disabled={!canMoveUp} onClick={() => moveShelfWithViewport(-1)}><ChevronUp size={15} /></button>}{canReorderShelf && <button aria-label={`Move ${shelf.name} down`} title="Move shelf down" disabled={!canMoveDown} onClick={() => moveShelfWithViewport(1)}><ChevronDown size={15} /></button>}</span>
        </span>
        <span className="shelf-mobile-bottom-row">
          {!virtual && <button type="button" className="button random-pick shelf-pick-action" disabled={!items.length} aria-label={`Pick randomly from ${shelf.name}`} onClick={onRandomOpen}><span>Pick</span><Shuffle size={15} /></button>}
          <span className="shelf-action-group shelf-content-actions">{canRemoveMirror && <button className="remove-main-mirror" onClick={onRemoveMirror} title="Remove this mirror; the original shelf stays unchanged"><X size={14} /><span>Remove from Main</span></button>}{canArrange && <button className="shelf-control-button arrange-button" aria-label={`Arrange items in ${shelf.name}`} title="Arrange Shelf" onClick={() => setArranging(true)}><ListOrdered size={15} /><span>Arrange Shelf</span></button>}</span>
          <span className="shelf-action-group shelf-add-actions">{canAdd && <Button className="shelf-control-button shelf-add-button" icon={Plus} onClick={onAdd}>Add Item</Button>}</span>
          <span className={cls('shelf-action-group shelf-set-actions', mobileShelfPaging && (previousEnabled || nextEnabled) && 'can-page-on-mobile')}>
            <button aria-label={`Show previous sets in ${shelf.name}`} disabled={!previousEnabled} onClick={() => scrollSegment(-1)}><ChevronLeft /></button>
            {segmentCount > 1 && <small>Sets {currentSegment * 2 + 1}{displaySegments[currentSegment]?.[1]?.length ? `\u2013${currentSegment * 2 + 2}` : ''}</small>}
            <button aria-label={`Show next sets in ${shelf.name}`} disabled={!nextEnabled} onClick={() => scrollSegment(1)}><ChevronRight /></button>
          </span>
          {titleActions && <span className="shelf-action-group wrapped-shelf-actions">{titleActions}</span>}
        </span>
      </div>
    </div>
    <div className="poster-track" ref={trackRef} onScroll={(event) => {
      const track = event.currentTarget;
      if (mobileShelfPaging) { syncMobilePager(track.scrollLeft); return; }
      const segment = track.querySelector('.poster-segment');
      const width = (segment?.offsetWidth || track.clientWidth) + 24;
      if (width > 0) setCurrentSegment(Math.max(0, Math.min(Math.round(track.scrollLeft / width), Math.max(segmentCount - 1, 0))));
    }}>
      {displaySegments.map((rows, segmentIndex) => {
        const renderSegment = mobileShelfPaging || Math.abs(segmentIndex - currentSegment) <= 1;
        return <ShelfPosterSegment
          key={segmentIndex}
          rows={rows}
          segmentIndex={segmentIndex}
          divided={segmentIndex < segmentCount - 1}
          renderSegment={renderSegment}
          numbered={shelf.numbered}
          datedItems={shelf.datedItems}
          seasonal={shelf.seasonal}
          animationShelf={shelf.shelf_id === 'seasonal-animation'}
          eagerPoster={eagerPosters && segmentIndex === 0}
          openingPosterSlots={segmentIndex === 0 ? openingPosterSlots : 0}
          canRate={canRate}
          virtual={virtual}
          actions={posterActions}
        />;
      })}
      {!displayItems.length && <div className="empty-poster">No items on this shelf yet.</div>}
    </div>
    {arranging && <ArrangeShelfDialog shelf={shelf} items={arrangeItems} onClose={() => setArranging(false)} onSave={async (nextItems, dateOrder) => { const previous = [...displayItems]; const visibleIdentities = new Set(displayItems.map(membershipIdentity)); setDisplayItems(nextItems.filter((item) => visibleIdentities.has(membershipIdentity(item)))); try { await onReorder(nextItems.map((item) => item.database_id), dateOrder); } catch (error) { setDisplayItems(previous); throw error; } }} />}
  </section>;
}

function WrappedShelf({ label, items, onOpen, filmstrip = false, viewerId, actions }) {
  const id = useId();
  const cards = useMemo(() => items.map((item) => ({
    ...item, item_id: item.id, database_id: item.id, reactionControl: { currentUserId: viewerId },
  })), [items, viewerId]);
  return <div className={cls('wrapped-virtual-shelf', filmstrip && 'is-filmstrip')}>
    <MediaShelf shelf={{ shelf_id: id, name: label }} items={cards} onOpen={onOpen} virtual titleActions={actions} />
  </div>;
}

function OrderButtons({ label, canMoveUp, canMoveDown, onMove, disabled }) {
  return <span className="order-buttons">
    <button type="button" aria-label={`Move ${label} up`} title="Move up" disabled={disabled || !canMoveUp} onClick={(event) => onMove(-1, event)}><ChevronUp size={15} /></button>
    <button type="button" aria-label={`Move ${label} down`} title="Move down" disabled={disabled || !canMoveDown} onClick={(event) => onMove(1, event)}><ChevronDown size={15} /></button>
  </span>;
}

function ArrangeShelfDialog({ shelf, items, onClose, onSave }) {
  const [history, setHistory] = useState(() => ({ past: [], present: createShelfDraft(items, shelf.datedItems ? shelf.dateOrder : 'manual'), future: [] }));
  const [saving, setSaving] = useState(false);
  const [drag, setDrag] = useState(null);
  const [positionDrafts, setPositionDrafts] = useState({});
  const [feedback, setFeedback] = useState([]);
  useEscape(onClose, !saving);
  const draft = history.present;
  const sets = canonicalSets(draft.items);
  const orderListRef = useRef(null);
  const moveByButton = (identity, position, direction, event) => {
    move(identity, position + direction);
    if (event.detail !== 0) return;
    window.requestAnimationFrame(() => {
      const row = Array.from(orderListRef.current?.querySelectorAll('[data-arrange-item]') || []).find((entry) => entry.dataset.arrangeItem === identity);
      const buttons = row?.querySelectorAll('.order-buttons button');
      const button = buttons?.[direction < 0 ? 0 : 1];
      (button?.disabled ? buttons[direction < 0 ? 1 : 0] : button)?.focus();
    });
  };
  const applyDraft = (update) => {
    setHistory((current) => {
      const next = update(current.present);
      return next === current.present ? current : { past: [...current.past, current.present], present: next, future: [] };
    });
    setFeedback([]);
  };
  const move = (identity, position) => applyDraft((current) => moveToPosition(current, identity, position));
  const setDateOrder = (dateOrder) => applyDraft((current) => setShelfDraftDateOrder(current, dateOrder));
  const sortByStars = (direction) => applyDraft((current) => sortShelfDraftByStars(current, direction));
  const chronological = draft.dateOrder !== 'manual';
  const hasStarRatings = draft.items.some((item) => normalizeStarRating(item.star_rating) !== null);
  const undo = () => {
    setHistory((current) => current.past.length ? { past: current.past.slice(0, -1), present: current.past.at(-1), future: [current.present, ...current.future] } : current);
    setPositionDrafts({});
    setFeedback([]);
  };
  const redo = () => {
    setHistory((current) => current.future.length ? { past: [...current.past, current.present], present: current.future[0], future: current.future.slice(1) } : current);
    setPositionDrafts({});
    setFeedback([]);
  };
  const commitPosition = (identity, currentPosition) => {
    const raw = positionDrafts[identity];
    if (raw === undefined) return;
    const position = Number(raw);
    if (!/^\d+$/.test(raw) || position < 1 || position > draft.items.length) setFeedback([`Enter a whole position from 1 to ${draft.items.length}.`]);
    else if (!canMoveShelfItem(draft, currentPosition - 1, position - 1)) {
      setFeedback(['Enter a position within the same date group.']);
    } else move(identity, position);
    setPositionDrafts((current) => { const next = { ...current }; delete next[identity]; return next; });
  };
  const renderSet = (set, setIndex) => {
    const start = setIndex * SHELF_SET_SIZE + 1;
    return <section className="arrange-set" key={setIndex}>
      <header><span><b>Set {setIndex + 1}</b><small>Positions {start}–{start + set.length - 1}</small></span></header>
      <ol className="arrange-slots" start={start}>{set.map((item, slotIndex) => {
        const identity = membershipIdentity(item);
        const title = cleanImportedMediaTitle(item.title);
        const position = start + slotIndex;
        const loggedDate = shelf.datedItems ? formatLoggedDate(item.logged_on) : '';
        const canMoveUp = canMoveShelfItem(draft, position - 1, position - 2);
        const canMoveDown = canMoveShelfItem(draft, position - 1, position);
        const canDrop = drag && canMoveShelfItem(draft, drag.position - 1, position - 1);
        const dropMarker = drag?.target === position && drag.position !== position
          ? drag.position < position ? 'drop-after' : 'drop-before'
          : '';
        return <li key={identity} data-arrange-item={identity} className={cls('arrange-entry', drag?.identity === identity && 'dragging', dropMarker)}
          draggable={!saving && (canMoveUp || canMoveDown)} onDragStart={(event) => {
            event.dataTransfer.setData('text/plain', identity);
            event.dataTransfer.effectAllowed = 'move';
            setDrag({ identity, position });
          }} onDragEnd={() => setDrag(null)}
          onDragOver={(event) => {
            if (!canDrop || saving) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            if (drag.target !== position) setDrag({ ...drag, target: position });
          }} onDragLeave={(event) => {
            if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
            setDrag((current) => current?.target === position ? { ...current, target: null } : current);
          }} onDrop={(event) => {
            if (!canDrop || saving) return;
            event.preventDefault();
            move(drag.identity, position);
            setDrag(null);
          }}>
          <GripVertical className="arrange-grip" size={14} aria-hidden="true" />
          <input className="arrange-position" aria-label={`Position for ${title}`} inputMode="numeric" disabled={saving || !(canMoveUp || canMoveDown)} value={positionDrafts[identity] ?? position} onChange={(event) => setPositionDrafts((current) => ({ ...current, [identity]: event.target.value.replace(/\D/g, '') }))} onBlur={() => commitPosition(identity, position)} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
          {item.poster_url ? <img src={cardPosterUrl(item.poster_url)} alt="" draggable={false} /> : <span className="arrange-poster-fallback"><Clapperboard size={13} /></span>}
          <span className="arrange-item-label"><strong title={title}>{title}</strong>{loggedDate && <time dateTime={item.logged_on}>{loggedDate}</time>}</span>
          <OrderButtons label={title} canMoveUp={canMoveUp} canMoveDown={canMoveDown} disabled={saving} onMove={(direction, event) => moveByButton(identity, position, direction, event)} />
        </li>;
      })}</ol>
    </section>;
  };
  const errors = feedback.length ? feedback : validateShelfDraft(draft);
  return createPortal(<div className="modal-layer editor-layer" onMouseDown={(event) => event.target === event.currentTarget && !saving && onClose()}><section className="media-edit-dialog arrange-dialog fixed-set-arranger" role="dialog" aria-modal="true" aria-labelledby="arrange-fixed-shelf-title"><button className="close" type="button" onClick={onClose} disabled={saving} aria-label="Close arranger"><X /></button><span className="eyebrow">ARRANGE SHELF</span><h2 id="arrange-fixed-shelf-title">{shelf.name}</h2>
    <div className="arrange-toolbar">
    <div className="arrange-history" role="toolbar" aria-label="Arrangement history"><button type="button" disabled={saving || !history.past.length} onClick={undo}><Undo2 size={14} />Undo</button><button type="button" disabled={saving || !history.future.length} onClick={redo}><Redo2 size={14} />Redo</button></div>
      <div className="arrange-history arrange-sort-order" role="group" aria-label="Order by stars">
        <span>Order by stars:</span>
        <button type="button" disabled={saving || chronological || !hasStarRatings} onClick={() => sortByStars('highest')}>Highest first</button>
        <button type="button" disabled={saving || chronological || !hasStarRatings} onClick={() => sortByStars('lowest')}>Lowest first</button>
      </div>
      {shelf.datedItems && <div className="arrange-history arrange-sort-order" role="group" aria-label="Order by date">
        <span>Order by date</span>
        <button type="button" disabled={saving} aria-pressed={draft.dateOrder === 'recent'} onClick={() => setDateOrder('recent')}>Most recent first</button>
        <button type="button" disabled={saving} aria-pressed={draft.dateOrder === 'earliest'} onClick={() => setDateOrder('earliest')}>Oldest first</button>
        <button type="button" disabled={saving} aria-pressed={!chronological} onClick={() => setDateOrder('manual')}>Manual</button>
      </div>}
      {chronological && <p className="arrange-date-hint">Move items within the same date. Choose Manual to move across dates or sort by stars.</p>}
    </div>
    <div className="arrange-lanes" ref={orderListRef}>
      <div className="arrange-lane-headings"><h3>ROW 1 SETS</h3><h3>ROW 2 SETS</h3></div>
      {Array.from({ length: Math.ceil(sets.length / 2) }, (_, pairIndex) => <div className="arrange-set-pair" key={pairIndex}>
        {sets.slice(pairIndex * 2, pairIndex * 2 + 2).map((set, offset) => renderSet(set, pairIndex * 2 + offset))}
      </div>)}
    </div>
    {errors.length > 0 && <div className="arrange-validation" role="alert"><strong>Before this shelf can be saved:</strong><ul>{errors.map((error) => <li key={error}>{error}</li>)}</ul></div>}
    <div className="dialog-actions"><button className="text-button" onClick={onClose} disabled={saving}>Cancel</button><Button disabled={saving || errors.length > 0} onClick={async () => { const validation = validateShelfDraft(draft); setFeedback(validation); if (validation.length) return; setSaving(true); try { await onSave(serializeShelfDraft(draft), draft.dateOrder); onClose(); } catch (error) { setFeedback([error?.message ? `The shelf order could not be saved: ${error.message}` : 'The shelf order could not be saved. Your draft is still here; try again or cancel to restore the last saved order.']); } finally { setSaving(false); } }}>{saving ? 'Saving...' : 'Save order'}</Button></div>
  </section></div>, document.body);
}

function CollectionBinDrawer({ loading = false, error = '', onRetry, libraries = [], media, shelves, libraryName, onClose, onError, onRestoreLibrary, onDeleteLibrary, onOpenMedia, onRestoreMedia, onDeleteMedia, onRestoreShelf, onDeleteShelf }) {
  const [busyId, setBusyId] = useState(null);
  useEscape(onClose);
  const run = async (id, action) => {
    setBusyId(id);
    try { await action(); } catch (error) { onError(error?.message ? `Bin update failed: ${error.message}` : 'That Bin item could not be updated.'); } finally { setBusyId(null); }
  };
  return createPortal(<div className="drawer-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <aside className="collection-bin-drawer">
      <button className="close" type="button" onClick={onClose} aria-label="Close Bin"><X /></button>
      <span className="eyebrow">COLLECTION BIN</span>
      <h2>Recently removed</h2>
      <p className="bin-intro">Restore anything you want to keep, or permanently delete it here when you are certain.</p>
      {loading && <div className="bin-loading" role="status"><RotateCw size={18} /><span><strong>Opening your complete Bin</strong><small>Your collection stays right where you left it.</small></span></div>}
      {!loading && error && <div className="bin-load-error" role="alert"><span><strong>The complete Bin could not be loaded</strong><small>{error}</small></span><button type="button" onClick={onRetry}>Try again</button></div>}
      {!loading && !error && !libraries.length && !media.length && !shelves.length && <div className="bin-empty"><Trash2 size={20} /><span>The Bin is empty.</span></div>}
      {libraries.length > 0 && <section className="bin-group"><header><span>LIBRARIES</span><small>{libraries.length}</small></header><div className="bin-list">
        {libraries.map((library) => <article className="bin-row-card shelf" key={library.id}><div className="bin-item-main"><span className="bin-shelf-mark"><BookOpen size={15} /></span><span><strong>{library.name}</strong><small>{LIBRARY_TYPE_DETAILS[library.type]?.label}</small></span></div><div className="bin-row-actions"><button type="button" disabled={busyId === library.id} onClick={() => run(library.id, () => onRestoreLibrary(library))}><RotateCw size={13} />Restore library</button>{!library.protected && <button className="permanent" type="button" disabled={busyId === library.id} onClick={() => run(library.id, () => onDeleteLibrary(library))}><Trash2 size={13} />Delete forever</button>}</div></article>)}
      </div></section>}
      {media.length > 0 && <section className="bin-group"><header><span>MEDIA</span><small>{media.length}</small></header><div className="bin-list">
        {media.map((item) => <article className="bin-row-card" key={item.database_id}>
          <button className="bin-item-main" onClick={() => onOpenMedia(item.item_id)}>{item.poster_url ? <img src={item.poster_url} alt="" /> : <span className="bin-poster-fallback"><Clapperboard size={14} /></span>}<span><strong>{cleanImportedMediaTitle(item.title)}</strong><small>{libraryTypeLabel(mediaSection(item))}{item.year ? ` · ${item.year}` : ''}</small></span></button>
          <div className="bin-row-actions"><button disabled={busyId === item.database_id} onClick={() => run(item.database_id, () => onRestoreMedia(item))}><RotateCw size={13} />Restore</button><button className="permanent" disabled={busyId === item.database_id} onClick={() => run(item.database_id, () => onDeleteMedia(item))}><Trash2 size={13} />Delete forever</button></div>
        </article>)}
      </div></section>}
      {shelves.length > 0 && <section className="bin-group"><header><span>SHELVES</span><small>{shelves.length}</small></header><div className="bin-list">
        {shelves.map((shelf) => <article className="bin-row-card shelf" key={shelf.shelf_id}><div className="bin-item-main"><span className="bin-shelf-mark"><ListOrdered size={15} /></span><span><strong>{shelf.name}</strong><small>{libraryTypeLabel(shelf.section)}</small></span></div><div className="bin-row-actions"><button disabled={busyId === shelf.shelf_id} onClick={() => run(shelf.shelf_id, () => onRestoreShelf(shelf))}><RotateCw size={13} />Restore</button><button className="permanent" disabled={busyId === shelf.shelf_id} onClick={() => run(shelf.shelf_id, () => onDeleteShelf(shelf))}><Trash2 size={13} />Delete forever</button></div></article>)}
      </div></section>}
    </aside>
  </div>, document.body);
}

function HeartEasterEgg({ variant, size }) {
  if (variant === 'everything-everywhere') return <span className="heart-easter-icon everything-heart" aria-hidden="true"><Heart size={size} fill="currentColor" /><i /></span>;
  if (variant === 'one-ring') return <span className="heart-easter-icon one-ring-heart" aria-hidden="true"><i /></span>;
  if (variant === 'pokemon') return <span className="heart-easter-icon pokeball-heart" aria-hidden="true"><i /></span>;
  if (variant === 'minecraft') return <span className="heart-easter-icon minecraft-heart" aria-hidden="true"><i /></span>;
  return <span className={cls('heart-easter-icon', `${variant}-heart`)} aria-hidden="true">{variant === 'fight-club' ? '👊' : '🧅'}</span>;
}

function ReactionButton({ item, kind, people = [], interestPeople, interestPriorityPeople, watchlistedPeople, canReact, currentUserId, onChange, labelled = false, readOnly = false }) {
  const [saving, setSaving] = useState(false);
  const active = people.some((person) => person.id === currentUserId);
  const names = people.map((person) => person.display_name || person.username).filter(Boolean);
  const isLike = kind === 'like';
  const label = isLike ? (active ? 'Loved' : 'Love') : (active ? 'Priority Watch' : 'Mark Priority Watch');
  const mobileLabel = isLike ? 'Love' : 'Mark Priority';
  const summary = names.length
    ? `${isLike ? 'Loved' : 'Priority Watch'} by ${names.join(', ')}`
    : (isLike ? 'No loves yet' : 'No Priority Stamps yet');
  const priorityPresentation = isLike ? null : priorityInterestPresentation({
    interestPeople,
    priorityPeople: interestPriorityPeople || people,
    watchlistedPeople,
  });
  const tooltip = isLike ? summary : priorityPresentation.tooltip;
  const count = isLike ? people.length : priorityPresentation.count;
  const Icon = isLike ? Heart : Stamp;
  const heartTransformation = isLike ? heartTransformationFor(item, currentUserId, people) : null;
  const className = cls('reaction-button', isLike ? 'like-reaction' : 'priority-reaction', active && 'active', labelled && 'labelled', count > 0 && 'has-count', heartTransformation && `heart-transformation ${heartTransformation}`);
  const icon = heartTransformation
    ? <HeartEasterEgg variant={heartTransformation} size={labelled ? 15 : 14} />
    : <Icon size={labelled ? 15 : 14} fill={isLike && active ? 'currentColor' : 'none'} />;
  if (readOnly) return <span className={cls(className, 'is-read-only')} role="img" aria-label={tooltip.replace(/\n+/g, '. ')} title={tooltip}>
    {icon}{labelled && <span>{label}</span>}{count > 0 && <small>{count}</small>}
  </span>;
  return <button
    type="button"
    className={className}
    aria-label={isLike ? `${label}. ${summary}` : tooltip.replace(/\n+/g, '. ')}
    aria-pressed={active}
    title={isLike ? tooltip : undefined}
    data-tooltip={isLike || !priorityPresentation.detailed ? tooltip : undefined}
    disabled={!canReact || saving}
    onPointerDown={(event) => event.stopPropagation()}
    onClick={async (event) => {
      event.stopPropagation();
      setSaving(true);
      try { await onChange(kind, !active); } finally { setSaving(false); }
    }}
  >
    {icon}
    {labelled && (mobileLabel !== label ? <>
      <span className="drawer-desktop-only">{label}</span>
      <span className="drawer-mobile-only">{mobileLabel}</span>
    </> : <span>{label}</span>)}
    {count > 0 && <small className={labelled ? 'drawer-desktop-only' : undefined}>{count}</small>}
    {!isLike && priorityPresentation.detailed && <span className="reaction-interest-tooltip" role="tooltip">
      <strong>Interest: {priorityPresentation.count}</strong>
      <span className="reaction-tooltip-section">
        <b>Priority Stamps: {priorityPresentation.priorityCount}</b>
        {priorityPresentation.priorityNames.map((person) => <span key={person.id || person.name}>{person.name}</span>)}
      </span>
      <span className="reaction-tooltip-section">
        <b>Watchlisted: {priorityPresentation.watchlistedCount}</b>
        {priorityPresentation.watchlistedNames.map((person) => <span className={person.muted ? 'is-muted' : undefined} key={person.id || person.name}>{person.name}</span>)}
      </span>
    </span>}
  </button>;
}

function ReactionControls({ item, canReact, currentUserId, onReaction, labelled = false, readOnly = false, children }) {
  const priorityAvailable = ['film', 'television'].includes(item.type);
  return <span className={cls('reaction-controls', labelled && 'labelled')}>
    {children}
    {priorityAvailable && <ReactionButton item={item} kind="priority" people={item.priorities || []} interestPeople={item.watchDemand} interestPriorityPeople={item.interestPriorities} watchlistedPeople={item.watchlistedBy} canReact={canReact} currentUserId={currentUserId} onChange={(kind, enabled) => onReaction(item, kind, enabled)} labelled={labelled} readOnly={readOnly} />}
    <ReactionButton item={item} kind="like" people={item.likes || []} canReact={canReact} currentUserId={currentUserId} onChange={(kind, enabled) => onReaction(item, kind, enabled)} labelled={labelled} readOnly={readOnly} />
  </span>;
}

function ProgressivePoster({ src, alt, eager = false, onError }) {
  const imageRef = useRef(null);
  const [shouldLoad, setShouldLoad] = useState(eager);
  useEffect(() => {
    if (eager) {
      setShouldLoad(true);
      return undefined;
    }
    if (shouldLoad) return undefined;
    const image = imageRef.current;
    if (!image) {
      setShouldLoad(true);
      return undefined;
    }
    const stopObserving = observeNearbyPoster(image, () => setShouldLoad(true));
    if (!stopObserving) setShouldLoad(true);
    return stopObserving || undefined;
  }, [eager, shouldLoad]);
  return <img ref={imageRef} src={shouldLoad ? src : undefined} alt={alt} loading={eager ? 'eager' : 'lazy'} fetchPriority={eager ? 'high' : 'auto'} decoding="async" onError={onError} />;
}

function WrappedPosterImage({ item, eager }) {
  return <ProgressivePoster src={cardPosterUrl(item.poster_url)} alt="" eager={eager}
    onError={(event) => { event.currentTarget.hidden = true; }} />;
}

// Non-interactive TV cards only need two clipped halves for a fractional star.
function TvCardRating({ value, title }) {
  const rating = normalizeStarRating(value);
  return <span className="star-rating is-read-only" role="img" aria-label={`${title} rating: ${rating ? `${rating} out of 5` : 'not rated'}`}>
    {[1, 2, 3, 4, 5].map((star) => rating === star - 0.5 ? [
      <span className="star-half is-filled" data-side="left" key={star - 0.5} />,
      <span className="star-half" data-side="right" key={star} />,
    ] : <span className={cls('star-half', star <= rating && 'is-filled')} data-side="both" key={star} />)}
  </span>;
}

function MediaCardDetails({ item, title, loggedDate, seasonal = false, watchlisted = false, audience, canRate = false, onRate, readOnly = false, readOnlyReactions = readOnly, currentUserId = item.reactionControl?.currentUserId }) {
  const tags = seasonal ? [] : mediaCardDisplayTags(item);
  const ratingValue = seasonal ? item.seasonalStarRating : item.star_rating;
  const Metadata = readOnly ? 'div' : 'button';
  return <>
      <div className="media-card-rating-row">
        {readOnly ? <TvCardRating value={ratingValue} title={title} />
          : <StarRating value={ratingValue} editable={!readOnly && canRate} pending={item.starRatingPending} onChange={onRate} label={`${title} rating`} />}
        <ReactionControls item={item} {...item.reactionControl} readOnly={readOnlyReactions} currentUserId={currentUserId} />
      </div>
      <Metadata className={cls('media-card-meta', !readOnly && 'media-card-open-meta')} {...(readOnly ? {} : { type: 'button', title: 'Open item' })}>
        {loggedDate && <time className="media-logged-date" dateTime={item.logged_on}>{loggedDate}</time>}
        {tags.length > 0 && (
          <span className="media-format-list">
            {tags.map((tag) => <span className={cls('media-format-tag', mediaTagTone(tag, item.type === 'game'))} key={tag}>{tag}</span>)}
          </span>
        )}
        {!seasonal && tags.length > 0 && item.year && <span className="media-meta-dash">—</span>}
        {!seasonal && item.year && <span className="media-year">{item.year}</span>}
        {!seasonal && item.priorities?.map((person) => <span className="card-interest" title={person.display_name || person.username} key={person.id || person.username}>— {String(person.display_name || person.username).slice(0, 1).toUpperCase()}</span>)}
        {seasonal ? item.seasonalCollectionOwner && <span className="media-collection-tag">{item.seasonalCollectionOwner}'s Collection</span>
          : <span className={cls('media-owned-tag', !item.owned && 'is-placeholder')} aria-hidden={!item.owned}>{item.owned ? 'Owned' : '\u00a0'}</span>}
        {watchlisted && <span className="media-owned-tag media-watchlist-tag">Watchlist</span>}
        {audience && <span className="featured-audience">{audience}</span>}
      </Metadata>
  </>;
}

function MediaCard({ item, seasonal, watchlisted, audience, shelfRank = null, showLoggedDate = false, eagerPoster = false, prioritizePoster = false, onClick, canRate, onRate, readOnlyReactions, selected, draggable, dragging, onDragStart, onDragEnd, onDrop }) {
  const title = cleanImportedMediaTitle(item.title);
  const loggedDate = showLoggedDate ? formatLoggedDate(item.logged_on) : '';
  const poster = cardPosterUrl(item.poster_url);
  const priorityPosterUrl = prioritizePoster ? openingPosterPreloadUrl(poster) : null;
  if (priorityPosterUrl) preload(priorityPosterUrl, { as: 'image', fetchPriority: 'high' });
  return (
    <article className={cls('media-card', dragging && 'is-dragging', item.optimistic && 'is-optimistic', selected && 'is-selected')} onClick={onClick} draggable={draggable} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragOver={(event) => draggable && event.preventDefault()} onDrop={(event) => { event.preventDefault(); onDrop?.(); }}>
      <button className="media-card-open" type="button" title={selected == null ? "Open item" : "Select favourite"} aria-pressed={selected}>
        {item.poster_url
          ? <ProgressivePoster src={poster} alt={`${title} poster`} eager={eagerPoster || Boolean(priorityPosterUrl)} />
          : <span className="poster-fallback"><Clapperboard /><span>{title}</span></span>}
        <span className="media-card-title">{title}</span>
      </button>
      <MediaCardDetails item={item} title={title} loggedDate={loggedDate} seasonal={seasonal} watchlisted={watchlisted} audience={audience} readOnly={selected != null} canRate={canRate} onRate={onRate} readOnlyReactions={readOnlyReactions} />
      {shelfRank !== null && <span className="shelf-rank" aria-label={`Shelf position ${shelfRank}`}>#{shelfRank}</span>}
    </article>
  );
}

function MediaDrawer({ item, tv = false, wrappedSnapshot = false, skipWatchProviders = false, socialAccessToken, onLogItem, blockingDialog: externalDialog, detailsPending, randomizerSelected = false, shelves, membershipShelves, libraries, originShelfId, onLoadShelves, onMoveShelf, onClose, canEdit, canSetOwned = canEdit, canManageShelves = canEdit, canRate, starRatingPending, onStarRatingChange, canReviewPoster, onFindPosters, onChoosePoster, onFindDetails, onChooseDetails, onUpdate, onUpdateShelves, canReact, currentUserId, onReaction, sourceCollectionTitle, canImport, onImport, onDelete, onRestore, watchlistRequest, watchlistRequestActions, watchlistRequestBusy, onRequestStampRemoval, onRequestMove, onRespondWatchlistRequest, onDismissWatchlistRequest, canonicalTitlesAvailable = false, canonicalTitlesPreview = false, canonicalIdentityPreview = false, isAdmin = false, onLoadVersionContext, onSaveCanonicalDefaults, notesAvailable = false, canEditNotes = canEdit }) {
  const [editing, setEditing] = useState(false);
  const [optimisticOwned, setOptimisticOwned] = useState(Boolean(item.owned));
  const [posterCandidates, setPosterCandidates] = useState(null);
  const [posterReviewBusy, setPosterReviewBusy] = useState(false);
  const [posterReviewError, setPosterReviewError] = useState('');
  const [posterReviewOpen, setPosterReviewOpen] = useState(false);
  const [detailReviewOpen, setDetailReviewOpen] = useState(false);
  const [canonicalDefaultsOpen, setCanonicalDefaultsOpen] = useState(false);
  const [shelvesOpen, setShelvesOpen] = useState(false);
  const [openSocialKey, setOpenSocialKey] = useState(null);
  const [openNotesKey, setOpenNotesKey] = useState(null);
  const notesButtonRef = useRef(null);
  function closeNotes() {
    setOpenNotesKey(null);
    requestAnimationFrame(() => notesButtonRef.current?.focus({ preventScroll: true }));
  }
  const mobileDrawerQuery = '(max-width: 760px), (hover: none) and (pointer: coarse)';
  const [mobileDrawer, setMobileDrawer] = useState(() => window.matchMedia(mobileDrawerQuery).matches);
  const socialButtonRef = useRef(null);
  const restoreTvSocialFocus = useRef(false);
  const currentItemId = useRef(item.database_id);
  currentItemId.current = item.database_id;
  const canOpenSocial = Boolean(socialAccessToken && item.database_id && !item.deleted_at);
  const socialKey = `${currentUserId}:${item.database_id}`;
  const socialOpen = canOpenSocial && openSocialKey === socialKey;
  const mobileSocialOpen = !tv && mobileDrawer && socialOpen;
  const inlineSocialOpen = socialOpen && !mobileSocialOpen;
  const tvSocialOpen = tv && inlineSocialOpen;
  const hasNotes = Boolean(item.notes?.trim());
  const supportedNotes = notesAvailable && !tv && !wrappedSnapshot && supportsMediaNotes(item);
  const canOpenNotes = supportedNotes && !detailsPending && (canEditNotes || hasNotes);
  const notesOpen = canOpenNotes && openNotesKey === socialKey;
  const blockingDialog = externalDialog || notesOpen;
  useEscape(tvSocialOpen ? closeSocial : onClose, !blockingDialog && !editing && !posterReviewOpen && !detailReviewOpen && !canonicalDefaultsOpen && !shelvesOpen && !watchlistRequest && !mobileSocialOpen, tvSocialOpen);
  useLayoutEffect(() => {
    if (inlineSocialOpen || !restoreTvSocialFocus.current) return;
    restoreTvSocialFocus.current = false;
    socialButtonRef.current?.focus({ preventScroll: true });
    socialButtonRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [inlineSocialOpen]);
  useEffect(() => {
    const query = window.matchMedia(mobileDrawerQuery);
    const update = () => setMobileDrawer(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [mobileDrawerQuery]);
  function closeSocial() {
    if (tv) restoreTvSocialFocus.current = true;
    setOpenSocialKey(null);
    if (!tv) requestAnimationFrame(() => socialButtonRef.current?.focus({ preventScroll: true }));
  }
  useEffect(() => { setOptimisticOwned(Boolean(item.owned)); }, [item.owned, item.database_id]);
  useEffect(() => {
    setPosterCandidates(null);
    setPosterReviewBusy(false);
    setPosterReviewError('');
    setPosterReviewOpen(false);
    setDetailReviewOpen(false);
    setCanonicalDefaultsOpen(false);
  }, [item.database_id]);
  const tags = mediaDisplayTags(item);
  const title = cleanImportedMediaTitle(item.title);
  const hasDescription = Boolean(item.description?.trim());
  const creator = item.director || item.creator;
  const isScreenMedia = ['film', 'television'].includes(item.type);
  const priorityInitials = item.priorities?.map((person) => <span className="interest-initial" title={person.display_name || person.username} key={person.id || person.username}>— {String(person.display_name || person.username).slice(0, 1).toUpperCase()}</span>);
  const easterEggQuote = drawerQuoteFor(item, { randomizer: randomizerSelected });
  const socialView = socialOpen && <MediaSocialView
    key={socialKey}
    item={item}
    title={title}
    accessToken={socialAccessToken}
    currentUserId={currentUserId}
    identityPreview={canonicalIdentityPreview}
    mobile={mobileSocialOpen}
    tv={tv}
    onBack={closeSocial}
  />;
  return (
    <div className="drawer-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <aside className="media-drawer public-drawer" role={tv || wrappedSnapshot ? 'dialog' : undefined} aria-modal={tv || wrappedSnapshot || undefined} aria-label={tv || wrappedSnapshot ? title : undefined} inert={mobileSocialOpen || editing || blockingDialog} aria-hidden={mobileSocialOpen || notesOpen || editing || undefined}>
        <button className="close" onClick={onClose} aria-label="Close media details"><X /></button>
        <div className={cls('drawer-layout', inlineSocialOpen && 'is-showing-social')}>
          <div className="drawer-poster">
            {easterEggQuote && <blockquote className="drawer-easter-quote">{easterEggQuote}</blockquote>}
            {item.poster_url
              ? <img src={item.poster_url} alt={`${title} poster`} />
              : <div className="poster-fallback"><Clapperboard /><span>{title}</span></div>}
          </div>
          <div className="drawer-copy" inert={inlineSocialOpen} aria-hidden={inlineSocialOpen || undefined}>
            {!isScreenMedia && <span className="drawer-mobile-only eyebrow">{item.type}</span>}
            <h1>{title}</h1>
            <div className="drawer-metadata eyebrow">
              <StarRating value={item.star_rating} editable={canRate} pending={starRatingPending} onChange={onStarRatingChange} label={`${title} rating`} />
              {tags.length > 0 && <span className="drawer-format-list">
                {tags.map((tag) => <span className={cls('drawer-format-tag', mediaTagTone(tag, item.type === 'game'))} key={tag}>{tag}</span>)}
              </span>}
              {creator && <span className="drawer-desktop-only">{creator}</span>}
              {item.runtime && <span>{item.runtime} min</span>}
              {item.year && <span>{item.year}</span>}
              {priorityInitials?.length > 0 && <span className="drawer-priority-initials">{priorityInitials}</span>}
            </div>
            {creator && <p className="drawer-mobile-only creator">{creator}</p>}
            <div className="drawer-status-actions">
              <ReactionControls item={item} canReact={canReact} currentUserId={currentUserId} onReaction={(_item, kind, enabled) => onReaction(kind, enabled)} readOnly={wrappedSnapshot} labelled>
                {canEdit && <Button className="drawer-edit-button primary" icon={Pencil} disabled={detailsPending} onClick={() => setEditing(true)}>Edit</Button>}
              </ReactionControls>
              {canSetOwned && <button className={cls('owned-toggle', optimisticOwned && 'active')} aria-pressed={tv ? optimisticOwned : undefined} onClick={async () => { const previous = optimisticOwned; const next = !previous; setOptimisticOwned(next); try { await onUpdate({ owned: next }, { success: next ? 'Marked as owned.' : 'Owned tag removed.', failure: 'Owned status could not be saved.' }); } catch { setOptimisticOwned(previous); } }}>
                <span className="owned-toggle-icon">{optimisticOwned ? <Check size={12} /> : <Plus size={12} />}</span>
                <OwnershipLabel owned={optimisticOwned} />
              </button>}
            </div>
            {(!wrappedSnapshot || hasDescription || hasNotes) && <div className="drawer-writing">
              <LightweightMarkdown className="drawer-description">{hasDescription ? item.description : 'No description has been added yet.'}</LightweightMarkdown>
              {hasDescription && hasNotes && <hr className="drawer-notes-divider" />}
              {hasNotes && <MediaNote key={item.database_id || item.item_id} className="drawer-description drawer-notes" text={item.notes} spoiler={item.notes_spoiler} />}
            </div>}
            <div className="genre-row">{item.genres?.map((genre) => <span key={genre}>{genre}</span>)}</div>
            {(canOpenSocial || canOpenNotes || (!tv && onLogItem)) && <div className="drawer-feature-actions">
              {canOpenSocial && <button className="drawer-social-trigger" ref={socialButtonRef} type="button" aria-haspopup={!tv && mobileDrawer ? 'dialog' : undefined} onClick={() => setOpenSocialKey(socialKey)}>
                <Users size={17} aria-hidden="true" />Social<ChevronRight size={15} aria-hidden="true" />
              </button>}
              {!tv && onLogItem && <button className="drawer-social-trigger" type="button" aria-haspopup="dialog" data-log-item onClick={onLogItem}>
                <BookOpen size={17} aria-hidden="true" />Log Item<ChevronRight size={15} aria-hidden="true" />
              </button>}
              {canOpenNotes && <button className="drawer-social-trigger" ref={notesButtonRef} type="button" aria-haspopup="dialog" onClick={() => setOpenNotesKey(socialKey)}>
                <Pencil size={17} aria-hidden="true" />{hasNotes ? 'Notes' : 'Add a note'}<ChevronRight size={15} aria-hidden="true" />
              </button>}
            </div>}
            {isScreenMedia && !skipWatchProviders && <WhereToWatch key={item.item_id} item={item} title={title} detailsPending={detailsPending} />}
            <div className="drawer-item-actions">
              <span className="drawer-collection-name">{sourceCollectionTitle}</span>
              {item.contributor && item.contributedShelfId && <span className="drawer-contributor"><UserRound size={13} />{personDisplayName(item.contributor)} added</span>}
              {!tv && !wrappedSnapshot && <button type="button" aria-label="Shelves" onClick={() => setShelvesOpen(true)}><ListOrdered size={14} />Shelves</button>}
              {canEdit && !item.poster_url && canReviewPoster && <button aria-label="Enrich poster" onClick={() => setPosterReviewOpen(true)}><Search size={14} />Enrich poster</button>}
              {canEdit && canReviewPoster && <button aria-label="Enrich details" onClick={() => setDetailReviewOpen(true)}><Search size={14} />Enrich details</button>}
              {!tv && isAdmin && canonicalTitlesAvailable && item.canonical_title_id && onSaveCanonicalDefaults && <button type="button" aria-label="Edit canonical defaults" onClick={() => setCanonicalDefaultsOpen(true)}><Layers size={14} />Edit canonical defaults</button>}
              {canEdit && (item.deleted_at ? <button aria-label="Restore from Bin" onClick={onRestore}>Restore from Bin</button> : <button aria-label="Move to Bin" onClick={onDelete}><Trash2 size={14} />Move to Bin</button>)}
              {watchlistRequestActions?.can_request_stamp_removal && <button type="button" disabled={watchlistRequestBusy} onClick={onRequestStampRemoval}><Stamp size={14} />Request priority stamp removal</button>}
              {(watchlistRequestActions?.move_options || []).map((option) => <button type="button" disabled={watchlistRequestBusy} onClick={() => onRequestMove(option)} key={`${option.club_id}-${option.source_shelf_id}`}><ListOrdered size={14} />Ask {option.target_name} to move this watched item out of {option.source_shelf_name}</button>)}
            </div>
            {canImport && <div className="drawer-import-actions"><Button className="drawer-import-button" icon={Download} onClick={onImport}>Import to Your Collection</Button></div>}
          </div>
          {inlineSocialOpen && <section className="item-social-inline" aria-labelledby="item-social-heading">{socialView}</section>}
        </div>
      </aside>
      {mobileSocialOpen && <MobileMediaSocial onClose={closeSocial}>{socialView}</MobileMediaSocial>}
      {notesOpen && <MediaNotesDialog key={socialKey} item={item} title={title} canEdit={canEditNotes} onClose={closeNotes} onSave={onUpdate} />}
      {editing && <EditMediaDialog item={item} allowSpoilers={supportedNotes} showLoggedDate={Boolean(item.logged_on || membershipShelves?.some((shelf) => shelf.datedItems && item.lists?.includes(shelf.shelf_id)))} canonicalTitlesAvailable={canonicalTitlesAvailable} onLoadVersionContext={onLoadVersionContext} onClose={() => setEditing(false)} onSaveDetails={onUpdate} onSaveRating={canRate ? onStarRatingChange : undefined} ratingPending={starRatingPending} />}
      {canonicalDefaultsOpen && onSaveCanonicalDefaults && <CanonicalDefaultsDialog item={item} onLoadVersionContext={onLoadVersionContext} onSave={onSaveCanonicalDefaults} onClose={() => setCanonicalDefaultsOpen(false)} />}
      {shelvesOpen && <ShelfMembershipDialog key={item.database_id} collectionTitle={sourceCollectionTitle} itemTitle={title} shelves={membershipShelves} libraries={libraries} originShelfId={originShelfId} selectedShelfIds={item.lists || []} canEdit={canManageShelves} onLoad={onLoadShelves} onUpdate={onUpdateShelves} onMove={onMoveShelf} onClose={() => setShelvesOpen(false)} />}
      {posterReviewOpen && <PosterEnrichmentDialog item={item} candidates={posterCandidates} busy={posterReviewBusy} error={posterReviewError} onClose={() => setPosterReviewOpen(false)} onLoad={async () => { const requestedItemId = item.database_id; setPosterReviewBusy(true); setPosterReviewError(''); try { const result = await onFindPosters(); if (currentItemId.current === requestedItemId) setPosterCandidates(result?.candidates || []); } catch (error) { if (currentItemId.current === requestedItemId) setPosterReviewError(error?.message || 'Provider candidates could not be loaded.'); } finally { if (currentItemId.current === requestedItemId) setPosterReviewBusy(false); } }} onChoose={(candidate) => { setPosterReviewOpen(false); setPosterReviewBusy(false); setPosterReviewError(''); onChoosePoster(candidate.poster_url).catch(() => null); }} />}
      {detailReviewOpen && <DetailEnrichmentDialog item={item} onClose={() => setDetailReviewOpen(false)} onLoad={onFindDetails} onChoose={async (candidate) => { await onChooseDetails(candidate); setDetailReviewOpen(false); }} />}
      {watchlistRequest && <WatchlistRequestDialog request={watchlistRequest} shelves={shelves} busy={watchlistRequestBusy} onRespond={onRespondWatchlistRequest} onDismiss={onDismissWatchlistRequest} />}
    </div>
  );
}

function MediaNotesDialog({ item, title, canEdit, onClose, onSave }) {
  const [form, setForm] = useState(() => mediaForm(item, item.type));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const closeButton = useRef(null);
  const headingId = useId();
  useEscape(onClose, !saving);
  useLayoutEffect(() => { closeButton.current?.focus({ preventScroll: true }); }, []);

  async function submit(event) {
    event.preventDefault();
    if (saving || !canEdit) return;
    const notes = form.notes.trim() || null;
    const notes_spoiler = Boolean(notes && form.notes_spoiler);
    if (notes === (item.notes?.trim() || null) && notes_spoiler === Boolean(item.notes_spoiler)) {
      onClose();
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave({ notes, notes_spoiler }, { success: notes ? 'Note saved.' : 'Note removed.' });
      onClose();
    } catch {
      setError('The note could not be saved. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return <div className="modal-layer editor-layer" onMouseDown={(event) => {
    if (event.target === event.currentTarget && !saving) onClose();
  }}>
    <form className="media-edit-dialog media-notes-dialog" role="dialog" aria-modal="true" aria-labelledby={headingId}
      onKeyDown={containLogDialogFocus} onSubmit={submit}>
      <button ref={closeButton} className="close" type="button" onClick={onClose} disabled={saving} aria-label="Close notes"><X /></button>
      <span className="eyebrow">{title}</span>
      <h2 id={headingId}>Notes</h2>
      {canEdit ? <div className="media-edit-grid">
        <MediaNoteFields form={form} setForm={setForm} rows={6} allowSpoilers protect={Boolean(item.notes_spoiler)} disabled={saving} />
      </div> : <MediaNote className="drawer-description drawer-notes" text={item.notes} spoiler={item.notes_spoiler} />}
      {error && <p className="auth-error" role="alert">{error}</p>}
      {canEdit && <div className="dialog-actions edit-media-actions">
        <button type="button" className="text-button" onClick={onClose} disabled={saving}>Cancel</button>
        <Button type="submit" icon={Check} disabled={saving}>{saving ? 'Saving…' : 'Save note'}</Button>
      </div>}
    </form>
  </div>;
}

function MobileMediaSocial({ onClose, children }) {
  const drawerRef = useRef(null);
  useEscape(onClose);
  useLayoutEffect(() => { drawerRef.current?.focus({ preventScroll: true }); }, []);
  function keepFocusInDrawer(event) {
    if (event.key !== 'Tab') return;
    const focusable = event.currentTarget.querySelectorAll('button:not(:disabled), a[href]');
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first) {
      event.preventDefault();
    } else if (event.shiftKey && (document.activeElement === first || document.activeElement === event.currentTarget)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }
  return <div className="item-social-layer" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={drawerRef} className="item-social-drawer" role="dialog" aria-modal="true" aria-labelledby="item-social-heading" tabIndex={-1} onKeyDown={keepFocusInDrawer}>{children}</section>
  </div>;
}

function MediaSocialView({ item, title, accessToken, currentUserId, identityPreview = false, mobile, tv, onBack }) {
  const backButton = useRef(null);
  const [snapshot, setSnapshot] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useLayoutEffect(() => { backButton.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    let open = true;
    loadMediaSocial(accessToken, item.database_id, identityPreview)
      .then((result) => { if (open) setSnapshot(result); })
      .catch(() => { if (open) setFailed(true); });
    return () => { open = false; };
  }, [accessToken, item.database_id, identityPreview, attempt]);

  return <>
      <div className="item-social-nav">
        {!mobile && <button ref={backButton} type="button" onClick={onBack}><ChevronLeft size={17} aria-hidden="true" />Back to item</button>}
        <h2 id="item-social-heading">Social</h2>
      </div>
      <div className="item-social-content" data-tv-scroll={tv ? '' : undefined}>
        <header className="item-social-title">
          {mobile && (item.poster_url ? <img src={item.poster_url} alt="" /> : <span className="item-social-no-poster"><Clapperboard size={22} aria-hidden="true" /></span>)}
          <div><h3>{title}</h3>{item.year && <p>{item.year}</p>}</div>
        </header>
        {snapshot && <>
          <dl className="item-social-totals">
            <div><dt>Average rating</dt><dd><Star className="item-social-gold" size={17} aria-hidden="true" />
              {snapshot.average_rating == null ? <span className="item-social-unrated">No ratings</span> : <>{Number(snapshot.average_rating).toFixed(1)} <small>/ 5</small></>}
            </dd></div>
            <div><dt>Loved</dt><dd><Heart className="item-social-red" size={17} aria-hidden="true" />{snapshot.love_count}</dd></div>
            <div><dt>Priority watches</dt><dd><Stamp className="item-social-stamp" size={17} aria-hidden="true" />{snapshot.priority_count}</dd></div>
          </dl>
          {snapshot.activity.length ? <div className="item-social-activity">
            {snapshot.activity.map((person) => <article className="item-social-entry" key={person.id}>
              <header>
                <UserAvatar person={person} />
                <div className="item-social-person">
                  <h4>{personDisplayName(person)}{person.id === currentUserId && <span className="item-social-you">You</span>}</h4>
                </div>
                {person.rating != null && <StarRating value={person.rating} label={`${personDisplayName(person)}’s rating`} />}
              </header>
              <MediaNote className="item-social-notes" text={person.notes} spoiler={person.notes_spoiler} />
              {(person.loved || person.priority) && <div className="item-social-reactions">
                {person.loved && <span><Heart className="item-social-red" size={14} aria-hidden="true" />Loved</span>}
                {person.priority && <span><Stamp className="item-social-stamp" size={14} aria-hidden="true" />Priority Watch</span>}
              </div>}
            </article>)}
          </div> : <div className="item-social-message"><Users size={23} aria-hidden="true" /><p>No activity from friends yet</p></div>}
        </>}
        {!snapshot && !failed && <div className="item-social-message" role="status"><p>Loading activity…</p><span className="skeleton-line" aria-hidden="true" /></div>}
        {failed && <div className="item-social-message" role="status">
          <p>Social activity couldn’t load.</p>
          <button type="button" className="text-button" onClick={() => { setFailed(false); setAttempt((value) => value + 1); }}>Try again</button>
        </div>}
      </div>
  </>;
}

function WatchlistRequestDialog({ request, shelves, busy, onRespond, onDismiss }) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [error, setError] = useState('');
  const isStampRequest = request.request_type === 'priority_stamp_removal';
  const RequestIcon = isStampRequest ? Stamp : ListOrdered;
  const validDestinations = (shelves || []).filter((shelf) => !shelf.deleted_at && !shelf.showInMainWatchlist && !shelf.virtual);
  useEscape(() => pickerOpen ? setPickerOpen(false) : onDismiss());
  const respond = async (response, destinationShelfId = null) => {
    setError('');
    try {
      await onRespond(response, destinationShelfId);
    } catch (requestError) {
      setError(requestError?.message || 'The request could not be updated. No changes were made.');
    }
  };
  return createPortal(
    <div className="modal-layer editor-layer watchlist-request-layer">
      <section className={cls('media-edit-dialog watchlist-request-dialog', isStampRequest ? 'stamp-request' : 'move-request')} role="dialog" aria-modal="true" aria-labelledby="watchlist-request-title">
        <button className="close" type="button" onClick={onDismiss} aria-label="Dismiss watchlist request"><X /></button>
        <div className="watchlist-request-dotted-strip" aria-hidden="true" />
        <header className="watchlist-request-hero">
          <span className="watchlist-request-emblem"><RequestIcon size={22} /></span>
          <span><small>{isStampRequest ? 'PRIORITY STAMP REQUEST' : 'WATCHED ITEM REQUEST'}</small><h2 id="watchlist-request-title">{request.media_title}</h2></span>
        </header>
        <div className="watchlist-request-body">
          <div className="watchlist-request-requester">
            <span className="watchlist-request-avatar" aria-hidden="true">{request.requester_name?.trim()?.charAt(0)?.toUpperCase() || 'M'}</span>
            <span><small>REQUESTED BY</small><strong>{request.requester_name}</strong></span>
          </div>
          <p className="watchlist-request-message">{watchlistRequestMessage(request)}</p>
          {!isStampRequest && request.source_shelf_name && <p className="watchlist-request-source"><ListOrdered size={15} /><span><small>CURRENT SHELF</small><strong>{request.source_shelf_name}</strong></span></p>}
          {isStampRequest
            ? <div className="watchlist-request-actions">
              <button className="watchlist-not-now" type="button" disabled={busy} onClick={onDismiss}>Not now</button>
              <button className="secondary-button" type="button" disabled={busy} onClick={() => respond('keep_stamp')}>Keep my stamp</button>
              <Button type="button" disabled={busy} onClick={() => respond('clear_stamp')}>Clear my stamp</Button>
            </div>
            : <>
              {!pickerOpen && <div className="watchlist-request-actions move-actions">
                <button className="watchlist-keep-tertiary" type="button" disabled={busy} onClick={() => respond('keep_in_watchlist')}>Keep in watchlist</button>
                <button className="watchlist-not-now" type="button" disabled={busy} onClick={() => respond('not_now')}>Not now</button>
                <Button className="watchlist-move-primary" icon={ListOrdered} type="button" disabled={busy} onClick={() => setPickerOpen(true)}>Move to another shelf</Button>
              </div>}
              {pickerOpen && <div className="watchlist-destination-picker">
                <div className="watchlist-picker-heading"><span className="watchlist-request-emblem"><ListOrdered size={18} /></span><span><small>CHOOSE A DESTINATION</small><h3>Move to another shelf</h3><p>Only shelves outside the Main Watchlist are available.</p></span></div>
                {!validDestinations.length
                  ? <div className="shelf-picker-state"><strong>No valid destination shelves</strong><span>Create a non-watchlist shelf, then return to this request.</span></div>
                  : <div className="shelf-picker">{validDestinations.map((shelf) => <button type="button" disabled={busy} key={shelf.shelf_id} onClick={() => respond('move_to_shelf', shelf.shelf_id)}><ListOrdered size={14} /><span><strong>{shelf.name}</strong>{shelf.subtitle && <small>{shelf.subtitle}</small>}</span></button>)}</div>}
                <button className="secondary-button" type="button" disabled={busy} onClick={() => { setPickerOpen(false); setError(''); }}>Cancel</button>
              </div>}
            </>}
          {error && <p className="field-error" role="alert">{error}</p>}
        </div>
      </section>
    </div>,
    document.body,
  );
}

function ShelfMembershipDialog({ collectionTitle, itemTitle, shelves, libraries, originShelfId, selectedShelfIds, canEdit, onLoad, onUpdate, onMove, onClose }) {
  const [loadedShelves, setLoadedShelves] = useState(null);
  const [loading, setLoading] = useState(Boolean(onLoad));
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [moveSourceId, setMoveSourceId] = useState('');
  const [moveDestinationId, setMoveDestinationId] = useState('');
  useEscape(onClose, !busy);
  const load = async () => {
    setLoading(true);
    setLoadError('');
    try {
      setLoadedShelves(await onLoad());
    } catch {
      setLoadError('The full shelf list could not be loaded.');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { if (onLoad) void load(); }, []);

  const visibleShelves = (loadedShelves || shelves).filter((shelf) => canEdit || selectedShelfIds.includes(shelf.shelf_id));
  const orderedLibraries = sortLibraries((libraries || []).filter((library) => !library.deleted_at));
  const knownLibraries = new Set(orderedLibraries.map((library) => library.id));
  const groups = orderedLibraries.map((library) => ({
    id: library.id, name: library.name, shelves: visibleShelves.filter((shelf) => shelf.library_id === library.id),
  })).filter((group) => group.shelves.length);
  const ungrouped = visibleShelves.filter((shelf) => !knownLibraries.has(shelf.library_id));
  if (ungrouped.length) groups.push({ id: 'other-shelves', name: '', shelves: ungrouped });

  const options = groups.flatMap((group) => group.shelves);
  const sourceShelves = options.filter((shelf) => selectedShelfIds.includes(shelf.shelf_id));
  const destinationShelves = options.filter((shelf) => shelf.shelf_id !== moveSourceId);
  const changeMemberships = async (action, failure) => {
    setBusy(true);
    setError('');
    try {
      if (await action() === false) return;
      setMoveSourceId('');
      setMoveDestinationId('');
    } catch (requestError) {
      setError(requestError?.message || failure);
    } finally {
      setBusy(false);
    }
  };
  const toggle = (shelf) => {
    const id = shelf.shelf_id;
    const next = selectedShelfIds.includes(id) ? selectedShelfIds.filter((value) => value !== id) : [...selectedShelfIds, id];
    void changeMemberships(() => onUpdate(selectedShelfIds, next, shelf), 'The shelf membership could not be changed.');
  };
  const shelfOptions = (available) => groups.map((group) => {
    const entries = group.shelves.filter((shelf) => available.includes(shelf));
    if (!entries.length) return null;
    const choices = entries.map((shelf) => <option value={shelf.shelf_id} key={shelf.shelf_id}>{shelf.name}</option>);
    return group.name ? <optgroup label={group.name} key={group.id}>{choices}</optgroup> : choices;
  });
  return createPortal(
    <div className="modal-layer editor-layer" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <section className="media-edit-dialog shelf-membership-dialog" role="dialog" aria-modal="true" aria-labelledby="shelf-membership-title">
        <button className="close" type="button" onClick={onClose} disabled={busy} aria-label="Close shelves"><X /></button>
        <span className="eyebrow">{collectionTitle}</span>
        <h2 id="shelf-membership-title">Shelves</h2>
        <p className="dialog-intro">{canEdit ? `Choose the shelves containing ${itemTitle}.` : `Shelves containing ${itemTitle}.`}</p>
        <div className="shelf-membership-list">
          {groups.map((group) => <section key={group.id}>
            {group.name && <h3>{group.name}</h3>}
            <div className="drawer-lists public-shelf-list">{group.shelves.map((shelf) => canEdit
              ? <button type="button" className={cls('public-shelf-chip', selectedShelfIds.includes(shelf.shelf_id) && 'active')} aria-pressed={selectedShelfIds.includes(shelf.shelf_id)} disabled={busy || Boolean(moveSourceId)} onClick={() => toggle(shelf)} key={shelf.shelf_id}>{selectedShelfIds.includes(shelf.shelf_id) ? <Check size={13} /> : <Plus size={13} />}{shelf.name}</button>
              : <span className="public-shelf-chip active" key={shelf.shelf_id}><Check size={13} />{shelf.name}</span>)}</div>
          </section>)}
          {loading && <small role="status">Loading shelves…</small>}
          {!loading && !loadError && !groups.length && <small>{canEdit ? 'No compatible shelves.' : 'No public shelf membership.'}</small>}
        </div>
        {loadError && <p className="auth-error">{loadError} <button type="button" className="text-button" onClick={load}>Try again</button></p>}
        {moveSourceId && <form className="item-shelf-move" onSubmit={(event) => {
          event.preventDefault();
          const source = sourceShelves.find((shelf) => shelf.shelf_id === moveSourceId);
          const destination = destinationShelves.find((shelf) => shelf.shelf_id === moveDestinationId);
          if (busy || !source || !destination) return;
          void changeMemberships(() => onMove(source, destination), 'The item could not be moved.');
        }}>
          <div>
            <label>From shelf<select value={moveSourceId} disabled={busy} onChange={(event) => { setMoveSourceId(event.target.value); setMoveDestinationId(''); }}>{shelfOptions(sourceShelves)}</select></label>
            <label>To shelf<select value={moveDestinationId} disabled={busy} onChange={(event) => setMoveDestinationId(event.target.value)}><option value="">Choose shelf</option>{shelfOptions(destinationShelves)}</select></label>
          </div>
          <p className="dialog-intro">The item’s other shelf memberships stay in place.</p>
          <div className="dialog-actions"><button type="button" className="text-button" disabled={busy} onClick={() => { setMoveSourceId(''); setMoveDestinationId(''); setError(''); }}>Cancel move</button><Button type="submit" icon={Redo2} disabled={busy || !moveDestinationId}>{busy ? 'Moving…' : 'Move item'}</Button></div>
        </form>}
        {error && <p className="auth-error" role="alert">{error}</p>}
        {!moveSourceId && <div className="dialog-actions">
          {canEdit && loadedShelves && sourceShelves.length > 0 && options.length > 1 && <Button className="quiet-button" icon={Redo2} disabled={busy} onClick={() => { setError(''); setMoveSourceId(sourceShelves.find((shelf) => shelf.shelf_id === originShelfId)?.shelf_id || sourceShelves[0].shelf_id); }}>Move item</Button>}
          <Button className="primary" onClick={onClose} disabled={busy}>Done</Button>
        </div>}
      </section>
    </div>,
    document.body,
  );
}

function PosterEnrichmentDialog({ item, candidates, busy, error, onClose, onLoad, onChoose, draft = false }) {
  useEscape(onClose);
  useEffect(() => { if (candidates === null && !busy) onLoad(); }, []);
  return <div className="modal-layer editor-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section className="media-edit-dialog enrichment-dialog">
    <button className="close" onClick={onClose} aria-label="Close poster enrichment"><X /></button><span className="eyebrow">ENRICH POSTER</span><h2>{cleanImportedMediaTitle(item.title)}</h2>
    <p className="dialog-intro">{draft ? 'Choose artwork to preview in your draft.' : 'Choose the correct artwork. Nothing is saved until you select an option.'}</p>
    {busy && candidates === null && <p className="enrichment-loading">Finding poster options…</p>}
    {candidates?.length > 0 && <div className="poster-candidate-grid">{candidates.map((candidate) => <button key={`${candidate.provider}-${candidate.id}`} disabled={busy} onClick={() => onChoose(candidate)}><img src={candidate.poster_url} alt={`Poster for ${candidate.title}`} /><span>{candidate.title}{candidate.year ? ` (${candidate.year})` : ''}</span><small>{candidate.provider}</small></button>)}</div>}
    {candidates?.length === 0 && !busy && <Empty>No poster options were found.</Empty>}{error && <p className="auth-error">{error}</p>}
    <div className="dialog-actions"><button className="text-button" onClick={onClose}>Discard</button></div>
  </section></div>;
}

function DetailEnrichmentDialog({ item, onClose, onLoad, onChoose, draftForm = null }) {
  useEscape(onClose);
  const [candidates, setCandidates] = useState(null);
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => { onLoad().then((result) => setCandidates(result?.candidates || [])).catch((loadError) => setError(loadError?.message || 'Detail options could not be loaded.')).finally(() => setBusy(false)); }, []);
  const [replace, setReplace] = useState(false);
  const fields = selected?.details ? Object.entries(selected.details).filter(([name, value]) => (
    value != null && value !== '' && (!Array.isArray(value) || value.length)
    && (!draftForm || draftDetailFields(draftForm.type).includes(name))
  )) : [];
  const replacements = fields.filter(([name, value]) => draftForm && String(draftForm[name]).trim() && detailFieldText(draftForm[name]) !== detailFieldText(value));
  const changes = Object.fromEntries(fields.filter(([name]) => !draftForm || !String(draftForm[name]).trim()
    || (replace && replacements.some(([key]) => key === name))).map(([name, value]) => [name, detailFieldText(value)]));
  return <div className="modal-layer editor-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section className="media-edit-dialog enrichment-dialog">
    <button className="close" onClick={onClose} aria-label="Close detail enrichment"><X /></button><span className="eyebrow">ENRICH DETAILS</span><h2>{cleanImportedMediaTitle(item.title)}</h2><p className="dialog-intro">{draftForm ? 'Pick a match to review. You can edit the results in your draft before saving.' : 'Pick the matching result. Saving fills blank fields only; your existing details are never replaced.'}</p>
    {busy && <p className="enrichment-loading">Finding matching details…</p>}
    {candidates?.length > 0 && <div className="detail-candidate-list">{candidates.map((candidate) => <button className={selected === candidate ? 'selected' : ''} key={`${candidate.provider}-${candidate.id}`} onClick={() => { setSelected(candidate); setReplace(false); }}><span><b>{candidate.title}</b><small>{candidate.year || 'Year unknown'} · {candidate.provider}</small></span><Check size={15} /></button>)}</div>}
    {candidates?.length === 0 && !busy && <Empty>No detail options were found.</Empty>}
    {selected && <div className="detail-preview">{fields.map(([name, value]) => <div key={name}><small>{name.replaceAll('_', ' ')}</small><span>{detailFieldText(value)}{replacements.some(([key]) => key === name) && <small className="detail-current-value">Current: {draftForm[name]}</small>}</span></div>)}</div>}
    {replacements.length > 0 && <label className="enrichment-replace"><input type="checkbox" checked={replace} onChange={(event) => setReplace(event.target.checked)} />Replace the current values shown above</label>}
    {error && <p className="auth-error">{error}</p>}
    <div className="dialog-actions"><button className="text-button" onClick={onClose}>Discard</button><Button icon={Check} disabled={!selected || busy || (draftForm && !Object.keys(changes).length)} onClick={async () => { setBusy(true); setError(''); try { await onChoose(draftForm ? changes : selected); } catch { setError(draftForm ? 'Those details could not be applied.' : 'Those details could not be saved.'); setBusy(false); } }}>{draftForm ? 'Use Details' : busy && selected ? 'Saving…' : 'Save New Details'}</Button></div>
  </section></div>;
}

function SearchModal({ data, query, setQuery, onClose, onOpen }) {
  useEscape(onClose);
  const normalizedQuery = query.trim().toLowerCase();
  const results = normalizedQuery
    ? active(data.media).filter((item) => mediaSearchText(item).includes(normalizedQuery))
    : [];

  return (
    <div className="modal-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="search-modal">
        <div className="search-box">
          <Search />
          <input autoFocus={shouldAutoFocusTextField()} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search films, television, books and video games…" />
          <button onClick={onClose} aria-label="Close collection search"><X /></button>
        </div>
        <div className="search-results">
          {normalizedQuery && results.slice(0, 40).map((item) => (
            <button key={item.item_id} onClick={() => onOpen(item.item_id)}>
              <span className="status-pill">{item.type}</span>
              <span><b>{cleanImportedMediaTitle(item.title)}</b><small>{item.creator || item.director || item.year || item.type}</small></span>
              <ChevronRight />
            </button>
          ))}
          {normalizedQuery && !results.length && <Empty>No results found.</Empty>}
          {!normalizedQuery && <Empty>Start typing to search the collection.</Empty>}
        </div>
      </div>
    </div>
  );
}


function ConfirmDialog({ title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', tone = 'default', optimistic = false, onLogInstead, sourceShelfName, onConfirm, onClose }) {
  useEscape(onClose);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <div className="modal-layer confirm-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section className="media-edit-dialog confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
    <button className="close" onClick={onClose} aria-label="Close confirmation"><X /></button>
    <span className="eyebrow">PLEASE CONFIRM</span><h2 id="confirm-title">{title}</h2><p className="dialog-intro">{message}</p>
    {error && <p className="auth-error">{error}</p>}
    <div className={cls('dialog-actions', onLogInstead && 'dialog-actions-log-instead')}>
      {onLogInstead && sourceShelfName && <div className="confirm-log-instead">
        <button className="drawer-social-trigger" type="button" aria-haspopup="dialog" onClick={onLogInstead} disabled={busy}><BookOpen size={15} aria-hidden="true" />Log instead</button>
        <small>This removes from {sourceShelfName}.</small>
      </div>}
      <button className="text-button" onClick={onClose} disabled={busy}>{cancelLabel}</button><Button className={tone === 'danger' ? 'confirm-danger' : ''} disabled={busy} onClick={async () => { if (optimistic) { onClose(); Promise.resolve(onConfirm()).catch(() => null); return; } setBusy(true); setError(''); try { await onConfirm(); onClose(); } catch { setError('That change could not be completed. Please try again.'); setBusy(false); } }}>{busy ? 'Working…' : confirmLabel}</Button>
    </div>
  </section></div>;
}

function UserAvatar({ person, size = 'medium', className = '' }) {
  return <span className={cls('user-avatar', `user-avatar-${size}`, avatarToneClass(person), className)} aria-hidden="true">{personInitial(person)}</span>;
}

function ClubMonogram({ name }) {
  return <span className="club-monogram" aria-hidden="true">{clubInitials(name)}</span>;
}

function HubEmpty({ title, children }) {
  return <div className="hub-empty"><UserRound size={18} /><strong>{title}</strong>{children && <small>{children}</small>}</div>;
}

function FightClubDialog({ prompt, onConfirm }) {
  const buttonRef = useRef(null);
  useEffect(() => {
    const previouslyFocused = document.activeElement;
    buttonRef.current?.focus();
    const containKeyboardFocus = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        buttonRef.current?.focus();
      }
    };
    window.addEventListener('keydown', containKeyboardFocus, true);
    return () => {
      window.removeEventListener('keydown', containKeyboardFocus, true);
      if (previouslyFocused instanceof HTMLElement) previouslyFocused.focus();
    };
  }, [prompt.step]);

  return createPortal(
    <div className="modal-layer fight-club-layer">
      <section
        className="media-edit-dialog fight-club-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="fight-club-dialog-title"
        aria-describedby="fight-club-dialog-message"
      >
        <div className="fight-club-dotted-strip" aria-hidden="true" />
        <div className="fight-club-dialog-body">
          <span className="eyebrow">FIGHT CLUB · RULE {prompt.step}</span>
          <h2 id="fight-club-dialog-title">{prompt.step === 1 ? 'The first rule' : 'The second rule'}</h2>
          <p id="fight-club-dialog-message">{prompt.message}</p>
          <div className="dialog-actions">
            <button ref={buttonRef} className="button primary" type="button" onClick={onConfirm}>OK</button>
          </div>
        </div>
      </section>
    </div>,
    document.body,
  );
}

function ShelfCollaborationInviteDialog({ notification, onOpen, onDismiss }) {
  useEscape(onDismiss);
  return createPortal(<div className="modal-layer editor-layer shelf-collaboration-invite-layer">
    <section className="media-edit-dialog shelf-collaboration-invite-dialog" role="dialog" aria-modal="true" aria-labelledby="shelf-collaboration-invite-title">
      <button className="close" type="button" onClick={onDismiss} aria-label="Acknowledge collaboration invitation"><X /></button>
      <div className="shelf-collaboration-dotted-strip" aria-hidden="true" />
      <div className="shelf-collaboration-invite-body">
        <span className="shelf-collaboration-invite-mark"><Users size={22} /></span>
        <span className="eyebrow">SHELF COLLABORATION</span>
        <h2 id="shelf-collaboration-invite-title">{notification.owner_name} invited you</h2>
        <p>You can add items to <strong>{notification.shelf_name}</strong>, then edit or move to Bin only the items you personally contribute.</p>
        <div className="dialog-actions"><button className="text-button" type="button" onClick={onDismiss}>Later</button><Button type="button" icon={ChevronRight} onClick={onOpen}>Open Shelf</Button></div>
      </div>
    </section>
  </div>, document.body);
}

function WatchlistRequestListDialog({ requests, onOpen, onClose }) {
  useEscape(onClose);
  return <div className="modal-layer editor-layer watchlist-request-list-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section className="media-edit-dialog watchlist-request-list" role="dialog" aria-modal="true" aria-labelledby="watchlist-request-list-title">
      <button className="close" type="button" onClick={onClose} aria-label="Close watchlist requests"><X /></button>
      <header className="watchlist-request-list-hero">
        <span className="watchlist-request-emblem"><Bell size={22} /></span>
        <span><small>SIGNED IN · WATCHLIST</small><h2 id="watchlist-request-list-title">{requests.length === 1 ? 'One request needs your attention' : `${requests.length} requests need your attention`}</h2><p>Choose a title to review the request.</p></span>
      </header>
      <div className="watchlist-request-list-items">{requests.map((request) => {
        const isStampRequest = request.request_type === 'priority_stamp_removal';
        return <button type="button" className="watchlist-request-list-item" key={request.id} onClick={() => onOpen(request)}>
          <span className={cls('watchlist-request-type-icon', isStampRequest ? 'stamp' : 'move')}>{isStampRequest ? <Stamp size={16} /> : <ListOrdered size={16} />}</span>
          <span><small>{isStampRequest ? 'PRIORITY STAMP' : 'WATCHED ITEM'}</small><strong>{request.media_title}</strong><span>{watchlistRequestMessage(request)}</span></span>
          <ChevronRight size={17} />
        </button>;
      })}</div>
    </section>
  </div>;
}

function UserHubRow({ user, meta, children, quiet = false }) {
  return <div className={cls('user-hub-row', quiet && 'quiet')}><UserAvatar person={user} /><span className="user-hub-identity"><strong>{personDisplayName(user)}</strong><small>@{user.username}{meta ? ` · ${meta}` : ''}</small></span><div className="user-hub-actions">{children}</div></div>;
}

function UsersDialog({ accessToken, currentUser, hub, setHub, refreshHub, notify, onClose, onVisibilityChanged }) {
  const dialogRef = useRef(null);
  const [activeTab, setActiveTab] = useState('friends');
  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [newClubName, setNewClubName] = useState('');
  const [createError, setCreateError] = useState('');
  const [expandedClubId, setExpandedClubId] = useState('');
  const [clubInvitees, setClubInvitees] = useState({});
  const [clubTransfers, setClubTransfers] = useState({});
  const [pending, setPending] = useState([]);
  const [confirmation, setConfirmation] = useState(null);
  useEscape(onClose, !confirmation);

  useEffect(() => {
    const dialog = dialogRef.current;
    const previousFocus = document.activeElement;
    const focusable = () => [...dialog.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')];
    focusable()[0]?.focus();
    const trap = (event) => {
      if (event.key !== 'Tab') return;
      const controls = focusable();
      if (!controls.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    dialog.addEventListener('keydown', trap);
    return () => { dialog.removeEventListener('keydown', trap); previousFocus?.focus?.(); };
  }, []);

  const users = hub?.users || [];
  const clubs = hub?.clubs || [];
  const invitations = hub?.club_invitations || [];
  const incoming = users.filter((user) => user.incoming);
  const sent = users.filter((user) => user.outgoing);
  const friends = users.filter((user) => user.friend);
  const normalizedQuery = query.trim().toLowerCase();
  const directory = users.filter((user) => !user.friend && !user.incoming && !user.outgoing && (!normalizedQuery || `${user.display_name} ${user.username}`.toLowerCase().includes(normalizedQuery)));
  const visibleDirectory = normalizedQuery ? directory : directory.slice(0, 8);
  const busy = (key) => pending.includes(key);
  const setBusy = (key, value) => setPending((current) => value ? unique([...current, key]) : current.filter((item) => item !== key));
  const updateUser = (id, changes) => setHub((current) => ({ ...current, users: current.users.map((user) => user.id === id ? { ...user, ...changes } : user) }));
  const runUserAction = async (key, user, optimistic, request, success, visibility = false) => {
    const previous = hub;
    setBusy(key, true);
    updateUser(user.id, optimistic);
    try { await request(); notify(success); await refreshHub(); if (visibility) await onVisibilityChanged(); }
    catch { setHub(previous); notify('That change could not be saved. Previous state restored.'); }
    finally { setBusy(key, false); }
  };
  const respondFriend = (user, accept) => runUserAction(`friend-${user.id}`, user, { incoming: false, friend: accept }, () => respondFriendRequest(accessToken, user.incoming_request_id, accept), accept ? `${user.display_name} is now your friend.` : 'Friend request declined.', accept);
  const respondInvitation = async (invite, accept) => {
    const key = `invitation-${invite.id}`;
    const previous = hub;
    setBusy(key, true);
    setHub({ ...hub, club_invitations: invitations.filter((row) => row.id !== invite.id), notification_count: Math.max(0, hub.notification_count - 1) });
    try { await respondClubInvitation(accessToken, invite.id, accept); notify(accept ? `Joined ${invite.club_name}.` : 'Club invitation declined.'); await refreshHub(); if (accept) await onVisibilityChanged(); }
    catch { setHub(previous); notify('Invitation could not be updated. Previous state restored.'); }
    finally { setBusy(key, false); }
  };
  const createClub = async (event) => {
    event.preventDefault();
    const name = newClubName.trim();
    if (!name) return;
    if (clubs.some((club) => club.name.toLowerCase() === name.toLowerCase())) { setCreateError('You already belong to a Club with this name.'); return; }
    const previous = hub;
    const temporary = { id: `optimistic-${Date.now()}`, name, owner_id: currentUser.id, member_ids: [currentUser.id], pending_invitee_ids: [], optimistic: true };
    setHub({ ...hub, clubs: [...clubs, temporary] });
    setCreateOpen(false); setNewClubName(''); setCreateError('');
    try { await createMemberClub(accessToken, name); notify(`${name} created.`); await refreshHub(); }
    catch { setHub(previous); setCreateOpen(true); setNewClubName(name); setCreateError('That Club could not be created. Check the name and try again.'); notify('Club could not be created. Previous state restored.'); }
  };

  return <div className="modal-layer editor-layer users-dialog-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section ref={dialogRef} className="media-edit-dialog users-dialog" role="dialog" aria-modal="true" aria-labelledby="users-title">
    <header className="people-dialog-header"><button className="close" onClick={onClose} aria-label="Close Users & Clubs"><X /></button><span className="eyebrow">PEOPLE & CLUBS</span><h2 id="users-title">Users & Clubs</h2><p>Friends can see each other’s collections and may be invited to Clubs.</p><div className="people-tabs" role="tablist" aria-label="Users and Clubs"><button role="tab" aria-selected={activeTab === 'friends'} aria-controls="friends-panel" className={activeTab === 'friends' ? 'active' : ''} onClick={() => setActiveTab('friends')}>Friends{incoming.length > 0 && <b>{incoming.length}</b>}</button><button role="tab" aria-selected={activeTab === 'clubs'} aria-controls="clubs-panel" className={activeTab === 'clubs' ? 'active' : ''} onClick={() => setActiveTab('clubs')}>Clubs{invitations.length > 0 && <b>{invitations.length}</b>}</button></div></header>
    <div className="people-dialog-body">
      {!hub && <div className="people-loading" aria-live="polite"><span /><span /><span />Loading friends and Clubs…</div>}
      {hub && activeTab === 'friends' && <div id="friends-panel" role="tabpanel" className="people-panel">
        <label className="people-search"><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search approved users" aria-label="Search approved users" />{query && <button onClick={() => setQuery('')} aria-label="Clear user search"><X size={14} /></button>}</label>
        <section className="people-section"><div className="section-heading"><div><span className="eyebrow">DIRECTORY</span><h3>Approved users</h3></div>{!normalizedQuery && directory.length > visibleDirectory.length && <small>Showing first {visibleDirectory.length}</small>}</div>
          {!visibleDirectory.length && <HubEmpty title="No approved users found">Try another display name or username.</HubEmpty>}
          {visibleDirectory.map((user) => <UserHubRow user={user} meta={user.shared_clubs?.length ? user.shared_clubs.join(', ') : ''} key={user.id}><Button disabled={busy(`friend-${user.id}`)} onClick={() => runUserAction(`friend-${user.id}`, user, { outgoing: true }, () => requestFriend(accessToken, user.id), 'Friend request sent.')}>Add friend</Button></UserHubRow>)}
        </section>
        <section className="people-section"><div className="section-heading"><div><span className="eyebrow">REQUESTS</span><h3>Friend requests</h3></div>{incoming.length + sent.length > 0 && <span>{incoming.length + sent.length}</span>}</div>
          {!incoming.length && !sent.length && <HubEmpty title="No friend requests">Incoming and sent requests will appear here.</HubEmpty>}
          {incoming.map((user) => <UserHubRow user={user} meta="Wants to be friends" key={user.id}><Button disabled={busy(`friend-${user.id}`)} onClick={() => respondFriend(user, true)}>Accept</Button><button className="secondary-button" disabled={busy(`friend-${user.id}`)} onClick={() => respondFriend(user, false)}>Decline</button></UserHubRow>)}
          {sent.map((user) => <UserHubRow user={user} meta="Request sent" quiet key={user.id}><span className="request-status"><Check size={13} />Request sent</span><button className="secondary-button" disabled={busy(`friend-${user.id}`)} onClick={() => runUserAction(`friend-${user.id}`, user, { outgoing: false }, () => cancelFriendRequest(accessToken, user.id), 'Friend request cancelled.')}>Cancel request</button></UserHubRow>)}
        </section>
        <section className="people-section"><div className="section-heading"><div><span className="eyebrow">FRIENDS</span><h3>Your friends</h3></div><span>{friends.length}</span></div>
          {!friends.length && <HubEmpty title="No friends yet">Search the approved-user directory to send a request.</HubEmpty>}
          {friends.map((user) => <UserHubRow user={user} meta={user.shared_clubs?.length ? user.shared_clubs.join(', ') : ''} key={user.id}><button className="secondary-button danger-text" disabled={busy(`friend-${user.id}`)} onClick={() => setConfirmation({ title: `Unfriend ${user.display_name}?`, message: 'You will immediately lose friend-only collection access. Shared Club access is unchanged.', confirmLabel: 'Unfriend', tone: 'danger', optimistic: true, onConfirm: () => runUserAction(`friend-${user.id}`, user, { friend: false }, () => unfriend(accessToken, user.id), `${user.display_name} removed from friends.`, true) })}>Unfriend</button></UserHubRow>)}
        </section>
      </div>}
      {hub && activeTab === 'clubs' && <div id="clubs-panel" role="tabpanel" className="people-panel">
        {invitations.length > 0 && <section className="people-section club-invitations"><div className="section-heading"><div><span className="eyebrow">INVITATIONS</span><h3>Club invitations</h3></div><span>{invitations.length}</span></div>{invitations.map((invite) => <div className="club-invitation-row" key={invite.id}><ClubMonogram name={invite.club_name} /><span><strong>{invite.club_name}</strong><small>{invite.invited_by} invited you to join.</small></span><div><Button disabled={busy(`invitation-${invite.id}`)} onClick={() => respondInvitation(invite, true)}>Accept</Button><button className="secondary-button" disabled={busy(`invitation-${invite.id}`)} onClick={() => respondInvitation(invite, false)}>Decline</button></div></div>)}</section>}
        <div className="clubs-heading"><div><span className="eyebrow">CLUBS</span><h3>Your Clubs</h3></div><Button icon={Plus} onClick={() => { setCreateOpen(true); setCreateError(''); }}>Create Club</Button></div>
        {createOpen && <form className="create-club-panel" onSubmit={createClub}><div><label htmlFor="new-club-name">Club name</label><input id="new-club-name" autoFocus={shouldAutoFocusTextField()} value={newClubName} onChange={(event) => setNewClubName(event.target.value)} placeholder="Enter a Club name" maxLength="80" />{createError && <small className="field-error">{createError}</small>}</div><span><button type="button" className="secondary-button" onClick={() => { setCreateOpen(false); setNewClubName(''); setCreateError(''); }}>Cancel</button><Button type="submit" disabled={!newClubName.trim()}>Create</Button></span></form>}
        <div className="club-card-list">{!clubs.length && <HubEmpty title="No Clubs yet">Create a Club, then invite friends to build its Watchlist.</HubEmpty>}{clubs.map((club) => <ClubHubCard key={club.id} club={club} users={users} currentUser={currentUser} hub={hub} setHub={setHub} accessToken={accessToken} expanded={expandedClubId === club.id} onToggle={() => setExpandedClubId((current) => current === club.id ? '' : club.id)} inviteeId={clubInvitees[club.id] || ''} transferId={clubTransfers[club.id] || ''} setInviteeId={(value) => setClubInvitees((current) => ({ ...current, [club.id]: value }))} setTransferId={(value) => setClubTransfers((current) => ({ ...current, [club.id]: value }))} setConfirmation={setConfirmation} refreshHub={refreshHub} notify={notify} onVisibilityChanged={onVisibilityChanged} />)}</div>
      </div>}
    </div>
  </section>{confirmation && <ConfirmDialog {...confirmation} onClose={() => setConfirmation(null)} />}</div>;
}

function ClubHubCard({ club, users, currentUser, hub, setHub, accessToken, expanded, onToggle, inviteeId, transferId, setInviteeId, setTransferId, setConfirmation, refreshHub, notify, onVisibilityChanged }) {
  const isOwner = club.owner_id === currentUser.id;
  const memberCount = club.member_ids.length;
  const pendingInvitees = club.pending_invitee_ids || [];
  const memberUsers = club.member_ids.map((id) => id === currentUser.id ? { ...currentUser, id } : users.find((user) => user.id === id)).filter(Boolean);
  const eligibleFriends = users.filter((user) => user.friend && !club.member_ids.includes(user.id) && !pendingInvitees.includes(user.id));
  const updateClub = (changes) => setHub((current) => ({ ...current, clubs: current.clubs.map((row) => row.id === club.id ? { ...row, ...changes } : row) }));
  const handleInvite = async () => {
    const selectedId = inviteeId;
    if (!selectedId) return;
    const previous = hub;
    updateClub({ pending_invitee_ids: unique([...pendingInvitees, selectedId]) });
    setInviteeId('');
    try { await inviteToClub(accessToken, club.id, selectedId); notify('Club invitation sent.'); await refreshHub(); }
    catch { setHub(previous); setInviteeId(selectedId); notify('Club invitation could not be sent. Previous state restored.'); }
  };
  const transfer = async (targetId) => {
    const previous = hub;
    updateClub({ owner_id: targetId });
    try { await transferClubOwnership(accessToken, club.id, targetId); notify('Club ownership transferred. You remain a member.'); await refreshHub(); }
    catch { setHub(previous); notify('Ownership could not be transferred. Previous owner restored.'); throw new Error('transfer failed'); }
  };
  const removeMember = async (user) => {
    const previous = hub;
    updateClub({ member_ids: club.member_ids.filter((id) => id !== user.id) });
    try { await removeClubMember(accessToken, club.id, user.id); notify(`${user.display_name} removed from ${club.name}.`); await refreshHub(); await onVisibilityChanged(); }
    catch { setHub(previous); notify('Member could not be removed. Previous membership restored.'); throw new Error('remove failed'); }
  };
  const leaveOrDelete = async () => {
    const previous = hub;
    setHub((current) => ({ ...current, clubs: current.clubs.filter((row) => row.id !== club.id) }));
    try { await leaveClub(accessToken, club.id); notify(isOwner ? `${club.name} deleted.` : `Left ${club.name}.`); await refreshHub(); await onVisibilityChanged(); }
    catch { setHub(previous); notify('That Club change could not be completed. Previous state restored.'); throw new Error('leave failed'); }
  };
  return <article className={cls('club-hub-card', expanded && 'expanded', club.optimistic && 'is-optimistic')}>
    <div className="club-card-summary"><div><ClubMonogram name={club.name} /><span><strong>{club.name}</strong><small>{memberCount} active member{memberCount === 1 ? '' : 's'} · {isOwner ? 'You own this Club' : 'Member'}</small></span></div><div className="club-card-members" aria-label={`${memberCount} members`}>{memberUsers.slice(0, 5).map((user) => <UserAvatar person={user} key={user.id} />)}{memberCount > 5 && <span>+{memberCount - 5}</span>}</div><button className="secondary-button manage-club-button" disabled={club.optimistic} onClick={onToggle} aria-expanded={expanded}>{expanded ? 'Close' : 'Manage'}<ChevronDown size={14} /></button></div>
    {expanded && <div className="club-management-panel">
      <section className="club-management-section"><div className="section-heading"><div><span className="eyebrow">MEMBERS</span><h4>Club members</h4></div><span>{memberCount}</span></div><div className="club-member-list">{memberUsers.map((user) => <div className="club-member-row" key={user.id}><UserAvatar person={user} /><span><strong>{personDisplayName(user)}{user.id === currentUser.id && <small className="current-user-label"> — You</small>}</strong><small>{user.username ? `@${user.username}` : 'Current account'}</small></span>{user.id === club.owner_id && <b className="role-label">Owner</b>}{isOwner && user.id !== currentUser.id && <button className="member-menu-action" onClick={() => setConfirmation({ title: `Remove ${user.display_name} from ${club.name}?`, message: 'Their Club collection access and contribution to this Club’s Main Watchlist will end immediately. Your friendship is unchanged.', confirmLabel: 'Remove member', tone: 'danger', optimistic: true, onConfirm: () => removeMember(user) })}>Remove member</button>}</div>)}</div></section>
      {isOwner && <section className="club-management-section"><div className="section-heading"><div><span className="eyebrow">INVITATIONS</span><h4>Invite a friend</h4></div></div>{eligibleFriends.length ? <div className="club-invite-control"><label><span>Friend</span><select value={inviteeId} onChange={(event) => setInviteeId(event.target.value)}><option value="">Choose a friend…</option>{eligibleFriends.map((user) => <option value={user.id} key={user.id}>{user.display_name} (@{user.username})</option>)}</select></label><Button disabled={!inviteeId} onClick={handleInvite}>Invite</Button></div> : <p className="club-inline-empty">{users.some((user) => user.friend) ? 'All of your eligible friends are already members or have a pending invitation.' : 'Add friends before inviting them to this Club.'}</p>}{pendingInvitees.length > 0 && <p className="pending-invites"><Check size={13} />{pendingInvitees.length} pending Club invitation{pendingInvitees.length === 1 ? '' : 's'}</p>}</section>}
      {isOwner && memberCount > 1 && <details className="club-advanced"><summary>Advanced Club settings<ChevronDown size={14} /></summary><div><h4>Transfer ownership</h4><p>The selected member will control invitations, members and Club settings. You will remain a member.</p><div className="club-invite-control"><label><span>New owner</span><select value={transferId} onChange={(event) => setTransferId(event.target.value)}><option value="">Choose a member…</option>{memberUsers.filter((user) => user.id !== currentUser.id).map((user) => <option value={user.id} key={user.id}>{user.display_name}</option>)}</select></label><button className="secondary-button" disabled={!transferId} onClick={() => { const target = memberUsers.find((user) => user.id === transferId); setConfirmation({ title: `Transfer ${club.name} to ${target?.display_name}?`, message: 'They will become the Club owner. You will keep normal member access.', confirmLabel: 'Transfer ownership', tone: 'danger', onConfirm: () => transfer(transferId) }); }}>Transfer</button></div></div></details>}
      <section className="club-danger-section"><div><span className="eyebrow">CLUB ACCESS</span>{isOwner && memberCount > 1 ? <><strong>Ownership must be transferred before leaving</strong><small>Choose another owner in Advanced Club settings first.</small></> : isOwner ? <><strong>Delete this Club</strong><small>This removes the Club and its independent Main Watchlist.</small></> : <><strong>Leave this Club</strong><small>You will lose this Club’s collection access and Main Watchlist.</small></>}</div>{!(isOwner && memberCount > 1) && <button className="danger-outline-button" onClick={() => setConfirmation({ title: isOwner ? `Delete ${club.name}?` : `Leave ${club.name}?`, message: isOwner ? 'This Club and its membership records will be permanently deleted.' : 'You will immediately lose access to this Club’s collections and Main Watchlist.', confirmLabel: isOwner ? 'Delete Club' : 'Leave Club', tone: 'danger', optimistic: true, onConfirm: leaveOrDelete })}>{isOwner ? 'Delete Club' : 'Leave Club'}</button>}</section>
    </div>}
  </article>;
}

function ShareCollectionDialog({ accessToken, collectionId, collectionTitle, notify, onClose }) {
  useEscape(onClose);
  const [share, setShare] = useState(undefined);
  const [publicStatus, setPublicStatus] = useState(undefined);
  const [linkMode, setLinkMode] = useState('secure');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    Promise.all([getCollectionShare(accessToken, collectionId), getPublicCollectionStatus(accessToken)])
      .then(([shareValue, publicValue]) => { if (!cancelled) { setShare(shareValue || null); setPublicStatus(publicValue); if (publicValue?.enabled) setLinkMode('short'); } })
      .catch(() => { if (!cancelled) setError('Sharing status could not be loaded. Please try again.'); });
    return () => { cancelled = true; };
  }, [accessToken, collectionId]);

  const shareUrl = share?.token ? buildCollectionShareUrl(share.token) : '';
  const publicUrl = publicStatus?.username ? buildPublicCollectionUrl(publicStatus.username) : '';
  const createOrRotate = async (rotate = false) => {
    if (rotate && !window.confirm('Create a new link? The current URL will stop working immediately.')) return;
    setBusy(true);
    setError('');
    try {
      const nextShare = await createCollectionShare(accessToken, collectionId, rotate);
      setShare(nextShare);
      notify(rotate ? 'New share link created. The old link is now unavailable.' : 'Share link created.');
    } catch {
      setError(rotate ? 'A new link could not be created. The current link is unchanged.' : 'The share link could not be created.');
    } finally {
      setBusy(false);
    }
  };
  const toggleEnabled = async () => {
    const previous = share;
    const optimistic = { ...share, enabled: !share.enabled };
    setShare(optimistic);
    setError('');
    try {
      const confirmed = await setCollectionShareEnabled(accessToken, collectionId, optimistic.enabled);
      setShare(confirmed);
      notify(confirmed.enabled ? 'Share link turned on.' : 'Share link turned off. The URL has been retained.');
    } catch {
      setShare(previous);
      setError('Sharing could not be changed. The previous setting has been restored.');
      notify('Share setting could not be saved. Previous setting restored.');
    }
  };
  const togglePublic = async () => {
    const previous = publicStatus;
    const optimistic = { ...publicStatus, enabled: !publicStatus.enabled };
    setPublicStatus(optimistic);
    setError('');
    try {
      const confirmed = await setPublicCollectionOpen(accessToken, optimistic.enabled);
      setPublicStatus(confirmed);
      notify(confirmed.enabled ? 'Account opened. Your short collection link is now available.' : 'Account closed. Your short collection link is now unavailable.');
    } catch {
      setPublicStatus(previous);
      setError('Account privacy could not be changed. The previous setting has been restored.');
      notify('Account privacy could not be saved. Previous setting restored.');
    }
  };
  const removeLink = async () => {
    if (!window.confirm('Delete this share link? Anyone using this URL will lose access immediately.')) return;
    const previous = share;
    setShare(null);
    setError('');
    try {
      await deleteCollectionShare(accessToken, collectionId);
      notify('Share link deleted.');
    } catch {
      setShare(previous);
      setError('The link could not be deleted. It has been restored.');
      notify('Share link could not be deleted. Previous link restored.');
    }
  };
  const copyLink = async (url, label = 'Share link') => {
    try {
      await navigator.clipboard.writeText(url);
      notify(`${label} copied.`);
    } catch {
      setError('The browser could not copy the link. Select the URL and copy it manually.');
    }
  };

  return <div className="modal-layer editor-layer share-dialog-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section className="media-edit-dialog share-collection-dialog" role="dialog" aria-modal="true" aria-labelledby="share-dialog-title">
    <button className="close" type="button" onClick={onClose} aria-label="Close share collection"><X /></button>
    <span className="eyebrow">READ-ONLY ACCESS</span><h2 id="share-dialog-title">Share Collection</h2>
    <p className="dialog-intro">Choose how people can open a read-only view of {collectionTitle}. Shared access never adds this collection to a sidebar or Main Watchlist.</p>
    <div className="share-mode-tabs" role="tablist" aria-label="Collection link type"><button role="tab" aria-selected={linkMode === 'secure'} className={linkMode === 'secure' ? 'active' : ''} onClick={() => setLinkMode('secure')}><Link2 size={16} /><span><strong>Secure link</strong><small>Long, private and independently revocable</small></span></button><button role="tab" aria-selected={linkMode === 'short'} className={linkMode === 'short' ? 'active' : ''} onClick={() => setLinkMode('short')}><UserRound size={16} /><span><strong>Short link</strong><small>Stable username URL for an Open account</small></span></button></div>
    {(share === undefined || publicStatus === undefined) && !error && <div className="share-loading">Checking sharing status…</div>}
    {share !== undefined && publicStatus !== undefined && linkMode === 'secure' && <div className="share-mode-panel" role="tabpanel"><div className="share-mode-explainer"><strong>Secure, private-by-link sharing</strong><p>Only someone with the full unguessable URL can open it. Turning it off or replacing it takes effect immediately.</p></div>
    {share === null && <div className="share-empty"><Link2 size={24} /><strong>Secure sharing is not set up</strong><small>Create an unguessable link that you can revoke at any time.</small><Button icon={Link2} disabled={busy} onClick={() => createOrRotate(false)}>{busy ? 'Creating…' : 'Create secure link'}</Button></div>}
    {share && <>
      <div className={cls('share-status', share.enabled ? 'enabled' : 'disabled')}><span><i />{share.enabled ? 'Sharing enabled' : 'Sharing disabled'}</span><small>{share.enabled ? 'Anyone with this exact URL can view this collection.' : 'This URL is retained but currently unavailable to visitors.'}</small></div>
      <label className="share-url-label">Secure URL<div className="share-url-row"><input readOnly value={shareUrl} onFocus={(event) => event.target.select()} /><Button icon={Copy} onClick={() => copyLink(shareUrl, 'Secure link')}>Copy link</Button></div></label>
      <div className="share-primary-actions"><Button className={share.enabled ? 'share-disable-button' : 'share-enable-button'} icon={Link2} onClick={toggleEnabled}>{share.enabled ? 'Turn link off' : 'Turn link on'}</Button></div>
      <div className="share-danger-zone"><div><strong>Replace or remove this link</strong><small>A new link immediately invalidates the old URL. Deleting removes sharing entirely.</small></div><span><Button className="quiet-button" disabled={busy} onClick={() => createOrRotate(true)}>{busy ? 'Creating…' : 'Create new link'}</Button><Button className="share-delete-button" icon={Trash2} onClick={removeLink}>Delete link</Button></span></div>
    </>}</div>}
    {share !== undefined && publicStatus !== undefined && linkMode === 'short' && <div className="share-mode-panel" role="tabpanel"><div className="share-mode-explainer"><strong>Short public username link</strong><p>Open accounts can be viewed by anyone at this stable address. Closing your account makes the URL unavailable until you reopen it.</p></div><div className={cls('share-status', publicStatus.enabled ? 'enabled' : 'disabled')}><span><i />Account {publicStatus.enabled ? 'Open' : 'Closed'}</span><small>{publicStatus.enabled ? 'Your short collection URL is available to everyone.' : 'Your short URL is retained, but it does not currently open your collection.'}</small></div><label className="share-url-label">Short URL<div className="share-url-row"><input readOnly value={publicUrl} onFocus={(event) => event.target.select()} /><Button icon={Copy} disabled={!publicStatus.enabled} onClick={() => copyLink(publicUrl, 'Short link')}>Copy link</Button></div></label><div className="public-privacy-action"><div><strong>{publicStatus.enabled ? 'Close your account' : 'Open your account'}</strong><small>{publicStatus.enabled ? 'The short URL will stop working immediately. Secure links are unchanged.' : 'Anyone will be able to view your read-only collection using your username URL.'}</small></div><Button className={publicStatus.enabled ? 'danger-outline-button' : 'share-enable-button'} onClick={togglePublic}>{publicStatus.enabled ? 'Switch to Closed' : 'Switch to Open'}</Button></div></div>}
    {error && <p className="auth-error">{error}</p>}
  </section></div>;
}

function ShelfOptions({ numbered, onNumberedChange, datedItems, onDatedItemsChange, mainWatchlist, onMainWatchlistChange, disabled = false }) {
  return <div className={cls('shelf-option-grid', onMainWatchlistChange && 'three-options')} role="group" aria-label="Shelf options">
    <label className="reading-list-designation"><input type="checkbox" checked={numbered} disabled={disabled} onChange={(event) => onNumberedChange(event.target.checked)} /><span><b>Numbered shelf</b><small>Show each item’s shelf position.</small></span></label>
    {onMainWatchlistChange && <label className="reading-list-designation shelf-edit-main-watchlist"><input type="checkbox" checked={mainWatchlist} disabled={disabled} onChange={(event) => onMainWatchlistChange(event.target.checked)} /><span><b>Include this in Main Watchlist</b><small>Share this shelf with your club.</small></span></label>}
    <label className="reading-list-designation"><input type="checkbox" checked={datedItems} disabled={disabled} onChange={(event) => onDatedItemsChange(event.target.checked)} /><span><b>Dated items</b><small>Show a logged date on item cards.</small></span></label>
  </div>;
}

function ShelfEditDialog({ shelf, collaborationCandidates = [], onCollaborationChange, canArrange, onArrange, canCurateMain, onToggleMain, canTransfer, onTransfer, onClose, onSave }) {
  useEscape(onClose);
  const [name, setName] = useState(shelf.name);
  const [subtitle, setSubtitle] = useState(shelf.subtitle || '');
  const [numbered, setNumbered] = useState(Boolean(shelf.numbered));
  const [datedItems, setDatedItems] = useState(Boolean(shelf.datedItems));
  const [mainWatchlist, setMainWatchlist] = useState(Boolean(shelf.showInMainWatchlist));
  const [collaboratorsOpen, setCollaboratorsOpen] = useState(false);
  const [collaborationBusy, setCollaborationBusy] = useState([]);
  const [collaborationError, setCollaborationError] = useState('');
  const collaboratorIds = shelf.collaboratorIds || [];
  const toggleCollaboration = async (user) => {
    if (collaborationBusy.includes(user.id)) return;
    const enabled = !collaboratorIds.includes(user.id);
    setCollaborationBusy((current) => [...current, user.id]);
    setCollaborationError('');
    try { await onCollaborationChange(user.id, enabled); }
    catch (error) { setCollaborationError(error?.message || 'Collaboration access could not be changed.'); }
    finally { setCollaborationBusy((current) => current.filter((id) => id !== user.id)); }
  };
  return <div className="modal-layer editor-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><form className="media-edit-dialog shelf-edit-dialog" onSubmit={(event) => { event.preventDefault(); const cleanedName = name.trim(); const cleanedSubtitle = subtitle.trim(); if ((!shelf.required && !cleanedName) || cleanedSubtitle.length > 180) return; onSave({ ...(shelf.required ? {} : { name: cleanedName }), subtitle: cleanedSubtitle || null, is_numbered: numbered, ...(datedItems !== Boolean(shelf.datedItems) ? { is_dated: datedItems } : {}) }); onClose(); }}>
    <button className="close" type="button" onClick={onClose} aria-label="Close shelf editor"><X /></button>
    <span className="eyebrow">EDIT SHELF</span><h2>{shelf.name}</h2>
    {!shelf.required && <label>Shelf name<input autoFocus={shouldAutoFocusTextField()} value={name} maxLength="100" onChange={(event) => setName(event.target.value)} required /></label>}
    <label>Subtitle <span className="field-hint">Optional</span><input autoFocus={shelf.required && shouldAutoFocusTextField()} value={subtitle} maxLength="180" onChange={(event) => setSubtitle(event.target.value)} placeholder="Add a short note beneath this shelf title" /></label>
    <ShelfOptions
      numbered={numbered} onNumberedChange={setNumbered}
      datedItems={datedItems} onDatedItemsChange={setDatedItems}
      mainWatchlist={mainWatchlist} onMainWatchlistChange={canCurateMain ? async (enabled) => {
        const previous = mainWatchlist;
        setMainWatchlist(enabled);
        try { await onToggleMain(enabled); } catch { setMainWatchlist(previous); }
      } : undefined}
    />
    <section className={cls('shelf-collaboration-editor', collaboratorsOpen && 'open')}>
      <button className="shelf-collaboration-toggle" type="button" aria-expanded={collaboratorsOpen} onClick={() => setCollaboratorsOpen((open) => !open)}>
        <span className="shelf-collaboration-mark"><Users size={16} /></span>
        <span><b>Invite to collaborate</b><small>Friends and mutual Club members can add and manage only their own contributions.</small></span>
        <ChevronDown size={16} />
      </button>
      {collaboratorsOpen && <div className="shelf-collaboration-people">
        {collaborationCandidates.length ? collaborationCandidates.map((user) => {
          const enabled = collaboratorIds.includes(user.id);
          const busy = collaborationBusy.includes(user.id);
          const connection = user.friend ? 'Friend' : `Mutual Club${user.shared_clubs?.length > 1 ? 's' : ''}`;
          return <button type="button" className={cls('shelf-collaborator-row', enabled && 'active')} disabled={busy} aria-pressed={enabled} onClick={() => toggleCollaboration(user)} key={user.id}>
            <UserAvatar person={user} />
            <span><strong>{personDisplayName(user)}</strong><small>{connection}</small></span>
            <span className="shelf-collaboration-state">{busy ? 'Saving…' : enabled ? <><Check size={13} />Collaborator</> : <><Plus size={13} />Invite</>}</span>
          </button>;
        }) : <p className="shelf-collaboration-empty">Add a friend or join a Club together before inviting collaborators.</p>}
        {collaborationError && <p className="auth-error" role="alert">{collaborationError}</p>}
      </div>}
    </section>
    {canArrange && <div className="shelf-edit-mobile-actions">
      {canArrange && <button className="shelf-control-button arrange-button" type="button" onClick={onArrange}><ListOrdered size={15} /><span>Arrange Shelf</span></button>}
    </div>}
    {canTransfer && <section className="shelf-transfer-section" aria-labelledby="shelf-transfer-options-title">
      <header><b id="shelf-transfer-options-title">Shelf location</b><small>Move this shelf or make an independent copy in a compatible library.</small></header>
      <div className="shelf-transfer-actions">
        <button type="button" disabled={shelf.required} title={shelf.required ? 'Protected shelves cannot be moved' : 'Move to another library'} onClick={() => onTransfer('move')}><Redo2 size={16} /><span><b>Move shelf</b><small>Transfer it to another library.</small></span></button>
        <button type="button" onClick={() => onTransfer('copy-owner')}><Copy size={16} /><span><b>Copy shelf</b><small>Create a separate duplicate.</small></span></button>
      </div>
      {shelf.required && <small>Protected shelves can be copied but cannot be moved.</small>}
    </section>}
    <small className="character-count">{subtitle.length} / 180</small>
    <div className="dialog-actions"><button className="text-button" type="button" onClick={onClose}>Cancel</button><Button type="submit" icon={Pencil} disabled={!shelf.required && !name.trim()}>Save Shelf</Button></div>
  </form></div>;
}

function ShelfTransferDialog({ transfer, sourceLibrary, sourceOwnerName, ownerData, loadDestinations, ownCollection, onClose, onConfirm, onViewResult }) {
  useEscape(onClose);
  const [destinationData, setDestinationData] = useState(ownerData);
  const [loading, setLoading] = useState(!ownerData);
  const [destinationLibraryId, setDestinationLibraryId] = useState('');
  const [name, setName] = useState(transfer.mode === 'move' ? transfer.shelf.name : `${transfer.shelf.name} (Copy)`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const sourceType = sourceLibrary?.type;
  const viewResult = (target) => {
    if (onViewResult) onViewResult(target);
    else window.dispatchEvent(new CustomEvent('media-room:view-copied-shelf', { detail: target }));
  };
  useEffect(() => {
    if (ownerData) return;
    let cancelled = false;
    setLoading(true);
    Promise.resolve(loadDestinations?.()).then((loaded) => {
      if (!cancelled) setDestinationData(loaded);
    }).catch(() => {
      if (!cancelled) setError('Your destination libraries could not be loaded.');
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [ownerData]);
  const compatibleLibraries = (destinationData?.libraries || [])
    .filter((library) => !library.deleted_at && library.type === sourceType)
    .filter((library) => transfer.mode !== 'move' || library.id !== sourceLibrary?.id);
  useEffect(() => {
    if (!destinationLibraryId && compatibleLibraries[0]) setDestinationLibraryId(compatibleLibraries[0].id);
  }, [compatibleLibraries.map((library) => library.id).join('|')]);
  useEffect(() => {
    if (transfer.mode === 'move') return;
    const destinationNames = (destinationData?.mediaShelves || [])
      .filter((shelf) => !shelf.deleted_at && shelf.library_id === destinationLibraryId)
      .map((shelf) => shelf.name);
    if (destinationNames.some((value) => value.trim().toLocaleLowerCase() === transfer.shelf.name.trim().toLocaleLowerCase())
      || destinationLibraryId === sourceLibrary?.id) {
      setName(copiedShelfName(transfer.shelf.name, destinationNames));
    }
  }, [destinationLibraryId]);
  const submit = async (event) => {
    event.preventDefault();
    if (busy || !destinationLibraryId || !name.trim()) return;
    setBusy(true);
    setError('');
    try {
      const completed = await onConfirm({ ...transfer, destinationLibraryId, name: name.trim() });
      if (transfer.mode === 'copy-visitor') setResult(completed);
    } catch (transferError) {
      setError(transferError?.message || 'The shelf operation failed. No partial copy was kept.');
    } finally {
      setBusy(false);
    }
  };
  const copyMode = transfer.mode !== 'move';
  return <div className="modal-layer editor-layer" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
    <form className="media-edit-dialog shelf-transfer-dialog" role="dialog" aria-modal="true" aria-labelledby="shelf-transfer-title" onSubmit={submit}>
      <button className="close" type="button" onClick={onClose} disabled={busy} aria-label="Close shelf transfer"><X /></button>
      <span className="eyebrow">{transfer.mode === 'move' ? 'MOVE SHELF' : 'COPY SHELF'}</span>
      <h2 id="shelf-transfer-title">{transfer.shelf.name}</h2>
      {transfer.mode === 'copy-visitor' && <div className="copy-source-summary"><span><b>Source owner</b>{sourceOwnerName}</span><span><b>Active items</b>{transfer.itemCount}</span></div>}
      {transfer.mode !== 'copy-visitor' && <p className="dialog-intro">{transfer.itemCount} active {transfer.itemCount === 1 ? 'item' : 'items'} will be {transfer.mode === 'move' ? 'moved atomically' : 'copied into independent records'}.</p>}
      {loading && <p className="shelf-picker-state" role="status">Loading compatible libraries…</p>}
      {!loading && !compatibleLibraries.length && <div className="shelf-picker-state error"><span>No active {LIBRARY_TYPE_DETAILS[sourceType]?.label || sourceType} destination library is available.</span>{ownCollection && transfer.mode === 'copy-visitor' && <button type="button" className="text-button" onClick={() => viewResult({ collection_id: ownCollection.id, library_id: null })}>Go to your collection to create one</button>}</div>}
      {compatibleLibraries.length > 0 && <label>Destination library<select value={destinationLibraryId} onChange={(event) => setDestinationLibraryId(event.target.value)} disabled={busy}>{compatibleLibraries.map((library) => <option value={library.id} key={library.id}>{library.name}{library.name === LIBRARY_TYPE_DETAILS[library.type]?.label ? '' : ` — ${LIBRARY_TYPE_DETAILS[library.type]?.label}`}</option>)}</select></label>}
      {copyMode && <label>New shelf name<input value={name} maxLength="100" onChange={(event) => setName(event.target.value)} disabled={busy} required /></label>}
      {copyMode && <p className="field-explanation">This creates a snapshot with independent media records. Main Watchlist inclusion starts disabled.</p>}
      {error && <p className="auth-error" role="alert">{error}</p>}
      {result && <div className="copy-success" role="status"><Check size={18} /><span><b>Shelf copied</b>The source will no longer affect your copy.</span><Button type="button" onClick={() => viewResult(result)}>View copied shelf</Button></div>}
      {!result && <div className="dialog-actions"><button className="text-button" type="button" onClick={onClose} disabled={busy}>Cancel</button><Button type="submit" icon={transfer.mode === 'move' ? Redo2 : Copy} disabled={busy || loading || !compatibleLibraries.length || (copyMode && !name.trim())}>{busy ? (transfer.mode === 'move' ? 'Moving…' : 'Copying…') : transfer.mode === 'move' ? 'Move Shelf' : 'Copy Shelf'}</Button></div>}
    </form>
  </div>;
}

function LibraryEditorDialog({ library, initialType = 'other', libraries, hasHistory, onClose, onSave, onSaveOrder }) {
  const startingType = library?.type || initialType || 'other';
  const defaults = libraryDefaults(startingType);
  const [draft, setDraft] = useState({
    name: library?.name || '',
    type: startingType,
    singular: library?.singular || defaults.singular,
    plural: library?.plural || defaults.plural,
    creator: library?.creator || defaults.creator,
  });
  const [automatic, setAutomatic] = useState({
    singular: !library || library.singular === defaults.singular,
    plural: !library || library.plural === defaults.plural,
    creator: !library || library.creator === defaults.creator,
  });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [libraryOrder, setLibraryOrder] = useState(null);
  const [savingOrder, setSavingOrder] = useState(false);
  const [orderError, setOrderError] = useState('');
  useEscape(onClose, !saving && !savingOrder);
  const orderedLibraries = sortLibraries(libraries.filter((entry) => !entry.deleted_at));
  const libraryById = new Map(orderedLibraries.map((entry) => [entry.id, entry]));
  const order = libraryOrder || orderedLibraries.map((entry) => entry.id);
  const orderChanged = order.some((id, index) => id !== orderedLibraries[index]?.id);
  const moveLibrary = (index, direction) => {
    const next = [...order];
    const target = index + direction;
    [next[index], next[target]] = [next[target], next[index]];
    setLibraryOrder(next);
    setOrderError('');
  };
  const submitOrder = async () => {
    setSavingOrder(true);
    try {
      await onSaveOrder(order);
      setLibraryOrder(null);
    } catch (error) {
      setOrderError(error?.message || 'The library order could not be saved.');
    } finally {
      setSavingOrder(false);
    }
  };
  const typeLocked = Boolean(library?.protected || (library && hasHistory));
  const setTerm = (field) => (event) => {
    setAutomatic((current) => ({ ...current, [field]: false }));
    setDraft((current) => ({ ...current, [field]: event.target.value }));
  };
  const changeType = (event) => {
    const type = event.target.value;
    const nextDefaults = libraryDefaults(type);
    setDraft((current) => ({
      ...current,
      type,
      singular: automatic.singular ? nextDefaults.singular : current.singular,
      plural: automatic.plural ? nextDefaults.plural : current.plural,
      creator: automatic.creator ? nextDefaults.creator : current.creator,
    }));
  };
  const submit = async (event) => {
    event.preventDefault();
    if (saving || savingOrder) return;
    const validation = validateLibraryDraft(draft, libraries, library?.id);
    setErrors(validation.errors);
    if (!validation.valid) return;
    setSaving(true);
    try {
      if (orderChanged) await onSaveOrder(order);
      await onSave(validation.values);
    } catch (error) {
      setErrors((current) => ({ ...current, form: error?.message || 'The library could not be saved.' }));
      setSaving(false);
    }
  };
  return <div className="modal-layer editor-layer" onMouseDown={(event) => event.target === event.currentTarget && !saving && !savingOrder && onClose()}>
    <form className="media-edit-dialog library-editor-dialog" role="dialog" aria-modal="true" aria-labelledby="library-editor-title" onSubmit={submit}>
      <button className="close" type="button" onClick={onClose} disabled={saving || savingOrder} aria-label="Close library editor"><X /></button>
      <span className="eyebrow">{library ? 'LIBRARY SETTINGS' : 'NEW LIBRARY'}</span>
      <h2 id="library-editor-title">{library ? `Edit ${library.name}` : 'Create Library'}</h2>
      <label>Library name<input autoFocus={shouldAutoFocusTextField()} value={draft.name} maxLength="50" aria-invalid={Boolean(errors.name)} aria-describedby={errors.name ? 'library-name-error' : undefined} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} required /></label>
      {errors.name && <small className="field-error" id="library-name-error">{errors.name}</small>}
      <label>Technical type<select value={draft.type} disabled={typeLocked} onChange={changeType}>{LIBRARY_TYPES.map((type) => <option value={type} key={type}>{LIBRARY_TYPE_DETAILS[type].label}</option>)}</select></label>
      {typeLocked && <p className="field-explanation">{library?.protected ? 'Default library types cannot be changed.' : 'A library type can change only before it has ever contained a shelf or item.'}</p>}
      <details className="library-terminology">
        <summary>Custom terminology</summary>
        <div className="library-terminology-grid">
          <label>Singular item term<input value={draft.singular} maxLength="40" aria-invalid={Boolean(errors.singular)} onChange={setTerm('singular')} required />{errors.singular && <small className="field-error">{errors.singular}</small>}</label>
          <label>Plural item term<input value={draft.plural} maxLength="40" aria-invalid={Boolean(errors.plural)} onChange={setTerm('plural')} required />{errors.plural && <small className="field-error">{errors.plural}</small>}</label>
          <label>Creator term<input value={draft.creator} maxLength="40" aria-invalid={Boolean(errors.creator)} onChange={setTerm('creator')} required />{errors.creator && <small className="field-error">{errors.creator}</small>}</label>
        </div>
      </details>
      {library && order.length > 1 && <section className="library-order" aria-labelledby="library-order-title">
        <h3 id="library-order-title">Library order</h3>
        <ol>{order.map((id, index) => {
          const entry = libraryById.get(id);
          if (!entry) return null;
          return <li key={id}><span>{entry.name}</span><OrderButtons label={entry.name} canMoveUp={index > 0} canMoveDown={index < order.length - 1} disabled={saving || savingOrder} onMove={(direction) => moveLibrary(index, direction)} /></li>;
        })}</ol>
        {orderError && <p className="auth-error" role="alert">{orderError}</p>}
        {orderChanged && <Button className="quiet-button" icon={Check} disabled={saving || savingOrder} onClick={submitOrder}>{savingOrder ? 'Saving order…' : 'Save order'}</Button>}
      </section>}
      {errors.form && <p className="auth-error" role="alert">{errors.form}</p>}
      <div className="dialog-actions"><button className="text-button" type="button" onClick={onClose} disabled={saving || savingOrder}>Cancel</button><Button type="submit" icon={library ? Check : Plus} disabled={saving || savingOrder}>{saving ? 'Saving…' : library ? 'Save Library' : 'Create Library'}</Button></div>
    </form>
  </div>;
}

function CreateShelfDialog({ section, terminology, nested = false, library, libraries = [], onChangeLibrary,
  librariesLoading, onRetryLibraries, canCreate = true, pendingAssignment = false, onClose, onSave }) {
  const [name, setName] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [mainWatchlist, setMainWatchlist] = useState(false);
  const [numbered, setNumbered] = useState(false);
  const [datedItems, setDatedItems] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [changingLibrary, setChangingLibrary] = useState(false);
  const titleId = useId();
  const libraryId = useId();
  const inputsLocked = saving || pendingAssignment;
  const close = () => { if (!saving) onClose(); };
  useEscape(close, true, saving);
  const submit = async (event) => {
    event.preventDefault();
    if (!name.trim() || saving || !canCreate) return;
    setSaving(true);
    setError('');
    try {
      await onSave({
        name: name.trim(),
        subtitle: subtitle.trim() || null,
        is_numbered: numbered,
        ...(datedItems ? { is_dated: true } : {}),
        ...(section === 'screen' ? { show_in_main_watchlist: mainWatchlist } : {}),
      });
    } catch (error) {
      if (nested) setError(error?.message || 'The shelf could not be saved.');
      setSaving(false);
    }
  };
  return <div className={cls('modal-layer editor-layer', nested && 'log-item-nested-layer')} onMouseDown={(event) => event.target === event.currentTarget && close()}><form className="media-edit-dialog shelf-edit-dialog create-shelf-dialog" role={nested ? 'dialog' : undefined} aria-modal={nested || undefined} aria-labelledby={titleId} onKeyDown={nested ? containLogDialogFocus : undefined} onSubmit={submit}>
    <button className="close" type="button" onClick={close} disabled={saving} autoFocus={nested && !shouldAutoFocusTextField()} aria-label="Close create shelf"><X /></button>
    <span className="eyebrow">NEW SHELF</span><h2 id={titleId}>Create a Shelf</h2><p className="dialog-intro">Organise {terminology?.plural?.toLocaleLowerCase() || 'items'} within this library.</p>
    {nested && <div className="log-item-library">
      {library ? changingLibrary ? <label htmlFor={libraryId}>Library<select autoFocus={shouldAutoFocusTextField()} id={libraryId} value={library.id} disabled={inputsLocked}
        onChange={(event) => onChangeLibrary(event.target.value)}>
        {libraries.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
      </select></label> : <>
        <div><span>Library</span><strong>{library.name}</strong></div>
        {libraries.length > 1 && <button className="text-button" type="button" onClick={() => setChangingLibrary(true)} disabled={inputsLocked}>Change Library</button>}
      </> : <p className="shelf-picker-state" role="status">{librariesLoading ? 'Loading libraries…' : 'No compatible libraries could be loaded.'}
        {!librariesLoading && onRetryLibraries && <button className="text-button" type="button" onClick={onRetryLibraries}>Try again</button>}
      </p>}
    </div>}
    <label>Shelf name<input autoFocus={shouldAutoFocusTextField()} value={name} readOnly={inputsLocked} maxLength="100" onChange={(event) => setName(event.target.value)} required /></label>
    <label>Subtitle <span className="field-hint">Optional</span><input value={subtitle} readOnly={inputsLocked} maxLength="180" onChange={(event) => setSubtitle(event.target.value)} placeholder="Add a short note beneath this shelf title" /></label>
    <ShelfOptions
      numbered={numbered} onNumberedChange={setNumbered}
      datedItems={datedItems} onDatedItemsChange={setDatedItems}
      mainWatchlist={mainWatchlist} onMainWatchlistChange={section === 'screen' ? setMainWatchlist : undefined}
      disabled={inputsLocked}
    />
    <small className="character-count">{subtitle.length} / 180</small>
    {error && <p className="auth-error" role="alert">{error}</p>}
    {nested && library && !canCreate && <p className="log-item-note">Shelf setup becomes available when logging opens.</p>}
    <div className="dialog-actions"><button className="text-button" type="button" onClick={onClose} disabled={saving}>Cancel</button><Button type="submit" icon={pendingAssignment ? Check : Plus} disabled={!name.trim() || saving || !canCreate}>
      {pendingAssignment ? saving ? 'Assigning…' : 'Assign Shelf' : saving ? 'Creating…' : 'Create Shelf'}
    </Button></div>
  </form></div>;
}

function RecoveryPasswordDialog({ account, onClose, onComplete }) {
  useEscape(onClose);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <div className="modal-layer recovery-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section className="account-dialog recovery-dialog" role="dialog" aria-modal="true" aria-labelledby="recovery-title"><button className="close" onClick={onClose} aria-label="Close password recovery"><X /></button><span className="eyebrow">PASSWORD RECOVERY</span><h2 id="recovery-title">Choose a new password</h2><p>Use at least eight characters. Your recovery link can only be used for this password change.</p>{account ? <form onSubmit={async(event)=>{event.preventDefault();if(password.length<8){setError('Use at least 8 characters.');return;}if(password!==confirmation){setError('The passwords do not match.');return;}setBusy(true);setError('');try{await updatePassword(account.session.access_token,password);await onComplete();}catch{setError('This recovery link is invalid or expired. Request a new link and try again.');setBusy(false);}}}><label>New password<input type="password" autoComplete="new-password" minLength="8" value={password} onChange={(event)=>setPassword(event.target.value)} required/></label><label>Confirm new password<input type="password" autoComplete="new-password" minLength="8" value={confirmation} onChange={(event)=>setConfirmation(event.target.value)} required/></label>{error&&<p className="auth-error">{error}</p>}<Button type="submit" disabled={busy}>{busy?'Saving…':'Set new password'}</Button></form>:<><p className="auth-error">This recovery link is invalid or expired.</p><Button onClick={onClose}>Return to sign in</Button></>}</section></div>;
}

function AccountWatchlistRequestRow({ request, openingRequestId, onOpen }) {
  const isStampRequest = request.request_type === 'priority_stamp_removal';
  const opening = openingRequestId === request.id;
  return <button className="account-watchlist-request-row" type="button" disabled={Boolean(openingRequestId)} aria-busy={opening} onClick={() => onOpen(request)}>
    <span className={cls('account-request-type', isStampRequest ? 'stamp' : 'move')}>{isStampRequest ? <Stamp size={15} /> : <ListOrdered size={15} />}</span>
    <span className="account-request-copy">
      <strong>{request.media_title}</strong>
      <small>{opening ? 'Opening request…' : isStampRequest ? `${request.requester_name} requested a Priority Stamp decision.` : `${request.requester_name} asked you to move this watched item.`}</small>
    </span>
    <ChevronRight className="account-request-chevron" size={16} />
  </button>;
}

function AccountWatchlistRequests({ requests, openingRequestId, onOpen }) {
  return <section className="account-watchlist-requests" aria-labelledby="account-watchlist-title">
    <div className="account-watchlist-dotted-strip" aria-hidden="true" />
    <header className="account-watchlist-summary">
      <span className="account-request-mark"><Bell size={16} /></span>
      <span><small>WATCHLIST REQUESTS</small><strong id="account-watchlist-title">{requests.length === 1 ? 'One request needs your attention' : `${requests.length} requests need your attention`}</strong></span>
      <b aria-label={`${requests.length} pending watchlist ${requests.length === 1 ? 'request' : 'requests'}`}>{requests.length}</b>
    </header>
    <div>{requests.map((request) => <AccountWatchlistRequestRow request={request} openingRequestId={openingRequestId} onOpen={onOpen} key={request.id} />)}</div>
  </section>;
}

function AccountShelfCollaborations({ notifications, onOpen }) {
  return <section className="account-shelf-collaborations" aria-labelledby="account-collaborations-title">
    <div className="shelf-collaboration-dotted-strip" aria-hidden="true" />
    <header><span className="account-request-mark"><Users size={16} /></span><span><small>COLLABORATIVE SHELVES</small><strong id="account-collaborations-title">Shared with you</strong></span></header>
    <div>{notifications.map((notification) => <button type="button" onClick={() => onOpen(notification)} key={notification.id}>
      <span><strong>{notification.shelf_name}</strong><small>{notification.owner_name} invited you to contribute.</small></span><ChevronRight size={16} />
    </button>)}</div>
  </section>;
}

function FeaturesLayer(props) {
  useEscape(props.onClose, !props.confirming);
  return <Suspense fallback={null}><HomeFeaturesDialog {...props} Button={Button} /></Suspense>;
}

function AccountDialog({ account, tv = false, onClose, onSignedIn, onSignedOut, onManageUsers, onOpenFeatures, onOpenShelfMatches, onOpenPreferences, onOpenWrappedArchive, activityDevicePreview, watchlistRequests = [], collaborationNotifications = [], onOpenWatchlistRequest, onOpenCollaboration, viewAsAdmin, onViewAsAdminChange, onAccountUpdated, notify }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [forgotten, setForgotten] = useState(false);
  const [signupRetryUntil, setSignupRetryUntil] = useState(0);
  const [signupRetrySeconds, setSignupRetrySeconds] = useState(0);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [nextDisplayName, setNextDisplayName] = useState(account?.profile?.display_name || '');
  const [nextPassword, setNextPassword] = useState('');
  const [openingRequestId, setOpeningRequestId] = useState('');
  const openingRequestRef = useRef('');
  useEscape(() => { if (!openingRequestRef.current) onClose(); });

  useEffect(() => {
    if (!signupRetryUntil) { setSignupRetrySeconds(0); return undefined; }
    const update = () => { const seconds = Math.max(0, Math.ceil((signupRetryUntil - Date.now()) / 1000)); setSignupRetrySeconds(seconds); if (!seconds) setSignupRetryUntil(0); };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [signupRetryUntil]);

  const submit = async (event) => {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      onSignedIn(await signInWithPassword(email.trim(), password));
    } catch {
      setError('We could not sign you in with those details.');
    } finally {
      setSubmitting(false);
    }
  };

  const register = async (event) => {
    event.preventDefault();
    setSubmitting(true); setError('');
    try {
      const result = await registerWithPassword({ email: email.trim(), password, username: username.trim().toLowerCase(), displayName: displayName.trim() });
      if (result.session) onSignedIn(await loadAuthenticatedAccount());
      else { setRegistering(false); setPassword(''); setError('Registration received. Check your email if Supabase asks you to confirm it, then wait for approval.'); }
    } catch (registrationError) {
      const { limited, retryAfter } = signupRateLimitDetails(registrationError);
      if (limited) {
        if (retryAfter) setSignupRetryUntil(Date.now() + retryAfter * 1000);
        setError('Signups are temporarily unavailable because the authentication email limit has been reached. Please try again later.');
      } else setError('We could not create that account. Try a different email or username.');
    }
    finally { setSubmitting(false); }
  };

  const leave = async () => {
    setSubmitting(true);
    try {
      await signOut();
    } catch {
      // Auth clears the stored session even if remote revocation is unavailable.
    } finally {
      onSignedOut();
      setSubmitting(false);
    }
  };
  const openAccountWatchlistRequest = async (request) => {
    if (openingRequestRef.current) return;
    openingRequestRef.current = request.id;
    setOpeningRequestId(request.id);
    try {
      await onOpenWatchlistRequest(request);
    } finally {
      openingRequestRef.current = '';
      setOpeningRequestId('');
    }
  };

  return (
    <div className="modal-layer" onMouseDown={(event) => event.target === event.currentTarget && !openingRequestRef.current && onClose()}>
      <section className="account-dialog" aria-label="Account">
        <button className="close" onClick={onClose} disabled={Boolean(openingRequestId)} aria-label="Close account"><X /></button>
        <div className="account-dialog-body">
        {account ? (
          <>
            <span className="eyebrow">SIGNED IN</span>
            <div className="account-identity"><UserAvatar person={account.profile} size="large" /><div><h2>{personDisplayName(account.profile, 'Media Room member')}</h2><p>{account.profile?.role === 'admin' && viewAsAdmin ? 'Administrator account' : account.profile?.deactivated_at ? 'Account deactivated — your library is safely stored.' : account.profile?.approved_at ? 'Approved member' : 'Pending approval'}</p></div></div>
            {watchlistRequests.length > 0 && <AccountWatchlistRequests requests={watchlistRequests} openingRequestId={openingRequestId} onOpen={openAccountWatchlistRequest} />}
            {collaborationNotifications.length > 0 && <AccountShelfCollaborations notifications={collaborationNotifications} onOpen={onOpenCollaboration} />}
            {!tv && account.profile?.role === 'admin' && <label className="admin-view-toggle"><input type="checkbox" checked={viewAsAdmin} onChange={(event) => onViewAsAdminChange(event.target.checked)} /><span><b>View as Admin</b><small>Turn on administrator controls and the full collection view.</small></span></label>}
            {activityDevicePreview && <label className="admin-view-toggle"><input type="checkbox" checked={activityDevicePreview.checked}
              onChange={(event) => activityDevicePreview.onChange(event.target.checked)} /><span><b>Preview Media Activity</b><small>Try Log Item on this device.</small></span></label>}
            <button className="account-settings-toggle" type="button" onClick={() => { setSettingsOpen((current) => !current); setError(''); }}>{settingsOpen ? 'Hide account settings' : 'Display name & password'}</button>
            {settingsOpen && <form className="account-settings" onSubmit={async (event) => { event.preventDefault(); setSubmitting(true); setError(''); try { let profile = account.profile; if (nextDisplayName.trim() !== account.profile.display_name) profile = await updateDisplayName(account.session.access_token, nextDisplayName.trim()); if (nextPassword) { if (nextPassword.length < 8) throw new Error('short-password'); await updatePassword(account.session.access_token, nextPassword); setNextPassword(''); } await onAccountUpdated(profile); } catch (settingsError) { setError(settingsError?.message === 'short-password' ? 'Use at least 8 characters for the new password.' : 'Those account settings could not be saved. Apply the latest Supabase migration and try again.'); } finally { setSubmitting(false); } }}>
              <label>Display name<input value={nextDisplayName} minLength="2" maxLength="80" onChange={(event) => setNextDisplayName(event.target.value)} required /></label>
              <label>New password <span className="field-hint">Optional</span><input type="password" value={nextPassword} minLength="8" autoComplete="new-password" onChange={(event) => setNextPassword(event.target.value)} placeholder="Leave blank to keep your password" /></label>
              <Button type="submit" disabled={submitting}>{submitting ? 'Saving…' : 'Save Account Settings'}</Button>
            </form>}
            {error && <p className="auth-error">{error}</p>}
            <div className="account-actions">{!tv && account.profile?.role === 'admin' && viewAsAdmin && <Button onClick={onManageUsers}>User Management</Button>}{onOpenWrappedArchive && <Button onClick={onOpenWrappedArchive}>Wrapped Archive</Button>}{onOpenPreferences && <Button onClick={onOpenPreferences}>Settings</Button>}{onOpenFeatures && <Button onClick={onOpenFeatures}>Features</Button>}{onOpenShelfMatches && <Button onClick={onOpenShelfMatches}>Shelf Matches</Button>}<Button icon={LogOut} onClick={leave} disabled={submitting}>Sign Out</Button></div>
            {tv && <div className="account-actions"><Button icon={RotateCw} onClick={() => window.location.reload()}>Refresh Site</Button></div>}
          </>
        ) : (
          <>
            <span className="eyebrow">ACCOUNT</span>
            <h2>{forgotten ? 'Reset your password' : registering ? 'Create account' : 'Sign in'}</h2>
            <p>{forgotten ? 'Enter your email and we’ll send a secure recovery link.' : 'Use your Media Room email and password.'}</p>
            <form onSubmit={forgotten ? async (event) => { event.preventDefault(); setSubmitting(true); setError(''); await requestPasswordRecovery(email.trim()); setSubmitting(false); notify('If an account exists for that email, a recovery link has been sent.'); setForgotten(false); } : registering ? register : submit}>
              {registering && <><label>Recognisable name<input value={displayName} onChange={(event) => setDisplayName(event.target.value)} required /></label><label>Username<input value={username} onChange={(event) => setUsername(event.target.value)} pattern="[a-z0-9_-]{3,32}" required /></label></>}
              <label>Email<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required /></label>
              {!forgotten && <div className="password-field"><label htmlFor="account-password">Password</label><span className="password-input"><input id="account-password" type={passwordVisible ? 'text' : 'password'} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={registering ? 'new-password' : 'current-password'} required /><button type="button" className="password-visibility-toggle" aria-label={passwordVisible ? 'Hide password' : 'Show password'} aria-pressed={passwordVisible} title={passwordVisible ? 'Hide password' : 'Show password'} onClick={() => setPasswordVisible((visible) => !visible)}>{passwordVisible ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}</button></span></div>}
              {registering && <p>Use a recognisable real name for this private group, and do not reuse an important password.</p>}
              {error && <p className="auth-error">{error}{signupRetrySeconds > 0 ? ` Try again in ${signupRetrySeconds}s.` : ''}</p>}
              <Button type="submit" icon={LogIn} disabled={submitting || (registering && signupRetrySeconds > 0)}>{submitting ? 'Working…' : forgotten ? 'Send recovery email' : registering ? signupRetrySeconds > 0 ? `Try again in ${signupRetrySeconds}s` : 'Create account' : 'Sign in'}</Button>
              {!registering && !forgotten && <button className="auth-switch" type="button" onClick={() => { setForgotten(true); setError(''); }}>Forgot your password?</button>}
              <button className="auth-switch" type="button" onClick={() => { if (forgotten) setForgotten(false); else setRegistering(!registering); setError(''); }}>{forgotten || registering ? 'Back to sign in' : 'Create an account'}</button>
            </form>
          </>
        )}
        </div>
      </section>
    </div>
  );
}


function mediaForm(item = {}, fallbackType = 'film') {
  return {
    title: item.title || '', type: item.type || fallbackType, year: item.year ?? '', creator: item.creator || '', director: item.director || '',
    description: item.description || '', notes: item.notes || '', notes_spoiler: Boolean(item.notes_spoiler), poster_url: item.poster_url || '',
    format: item.format || '', platforms: (item.platforms || []).join(', '), genres: (item.genres || []).join(', '),
    runtime: item.runtime ?? '', owned: Boolean(item.owned), star_rating: normalizeStarRating(item.star_rating),
  };
}

function MediaDetailFields({ form, setForm, section, terminology, compact = false, onScreenTypeChange, allowSpoilers = false, protectNote = false }) {
  const set = (name) => (event) => setForm((current) => ({ ...current, [name]: event.target.value }));
  return <div className="media-edit-grid optional-detail-grid">
    {section === 'screen' && <label>Type<select value={form.type} onChange={onScreenTypeChange || set('type')}><option value="film">Film</option><option value="television">Television</option></select></label>}
    <label>Year<input type="number" min="1000" max="3000" placeholder="YYYY" value={form.year} onChange={set('year')} /></label>
    {section === 'book' && <label>{terminology?.creator || 'Author'}<input value={form.creator} onChange={set('creator')} /></label>}
    {section === 'game' && <label>{terminology?.creator || 'Developer'} and/or Publisher<input value={form.creator} onChange={set('creator')} /></label>}
    {section === 'other' && <label>{terminology?.creator || 'Creator'}<input value={form.creator} onChange={set('creator')} /></label>}
    {onScreenTypeChange && form.type === 'television' && <label>Creator<input value={form.creator} onChange={set('creator')} /></label>}
    {section === 'screen' && <label>Director<input value={form.director} onChange={set('director')} /></label>}
    {section === 'game'
      ? <label>Platforms (comma separated)<input value={form.platforms} onChange={set('platforms')} placeholder="PC, PlayStation 5…" /></label>
      : <label>Format<input value={form.format} onChange={set('format')} placeholder={section === 'book' ? 'Hardback, paperback…' : section === 'other' ? 'Physical, digital…' : 'DVD, Blu-ray, 4K…'} /></label>}
    <label>Genres (comma separated)<input value={form.genres} onChange={set('genres')} placeholder="Drama, mystery…" /></label>
    {section === 'screen' && <label>Runtime (minutes)<input type="number" min="1" value={form.runtime} onChange={set('runtime')} /></label>}
    <label className="full">Poster URL<input type="url" value={form.poster_url} onChange={set('poster_url')} placeholder="https://…" /></label>
    <label className="full">Description<textarea value={form.description} onChange={set('description')} rows={compact ? 2 : 4} /></label>
    <MediaNoteFields form={form} setForm={setForm} rows={compact ? 2 : 3} allowSpoilers={allowSpoilers} protect={protectNote} />
  </div>;
}

function OwnershipLabel({ owned }) {
  if (owned) return 'Owned';
  return <>
    <span className="owned-label-desktop">Mark as Owned</span>
    <span className="owned-label-mobile">Mark Owned</span>
  </>;
}

function MediaRatingAndOwnership({ form, setForm, canRate, saving, ratingPending = false }) {
  return <div className="media-form-rating-and-ownership">
    {canRate && <StarRating value={form.star_rating} editable pending={saving || ratingPending} onChange={(rating) => setForm((current) => ({ ...current, star_rating: rating }))} />}
    <button type="button" className={cls('add-status-option owned', form.owned && 'active')} aria-pressed={form.owned} disabled={saving} onClick={() => setForm((current) => ({ ...current, owned: !current.owned }))}>
      <span>{form.owned ? <Check size={12} /> : <Plus size={12} />}</span><strong><OwnershipLabel owned={form.owned} /></strong>
    </button>
  </div>;
}

function detailFieldText(value) {
  return Array.isArray(value) ? value.join(', ') : String(value);
}

function draftDetailFields(type) {
  const fields = ['year', 'description', 'genres'];
  if (type === 'game') return [...fields, 'creator', 'platforms'];
  if (type === 'book') return [...fields, 'creator', 'format'];
  return [...fields, 'director', 'runtime', 'format'];
}

function DraftPosterReview({ item, onClose, onLoad, onChoose }) {
  const [candidates, setCandidates] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = async () => {
    setBusy(true);
    try {
      const result = await onLoad();
      setCandidates(result.candidates || []);
    } catch (loadError) {
      setError(loadError.message || 'Poster options could not be loaded.');
    } finally {
      setBusy(false);
    }
  };
  return <PosterEnrichmentDialog item={item} candidates={candidates} busy={busy} error={error} onClose={onClose} onLoad={load} onChoose={onChoose} draft />;
}

function AddMediaDialog({ accessToken, section, terminology, shelves, shelfLibraries, initialShelfIds = [], initialDraft = null, initialItem = null, importInspection = null, importInspectionLoading = false, canonicalTitlesAvailable = false, canonicalTitlesPreview = false, sourceCollectionTitle = '', importMode = false, fixedShelf = false, loggingAvailable = false, activityPreview = false, shelvesLoading = false, shelvesError = '', onRetryShelves, onClose, onSave }) {
  const [form, setForm] = useState(() => {
    if (initialDraft?.form) return initialDraft.form;
    const base = mediaForm(initialItem || {}, section === 'screen' ? 'film' : section);
    return importMode ? { ...base, notes: '', format: '', platforms: '', owned: false, star_rating: null } : base;
  });
  const [loggedDate, setLoggedDate] = useState(initialDraft?.loggedDate || '');
  const [priorityWatch, setPriorityWatch] = useState(initialDraft?.priorityWatch || false);
  const [versionMode, setVersionMode] = useState(initialDraft?.versionMode || 'keep_existing');
  const [importMetadataSource, setImportMetadataSource] = useState('source_snapshot');
  const [importVersionAction, setImportVersionAction] = useState('keep_existing');
  const [shelfIds, setShelfIds] = useState(() => initialDraft
    ? initialShelfIds.filter((id) => shelves.some((shelf) => shelf.shelf_id === id)) : initialShelfIds);
  const submitted = useRef(false);
  const optionalFieldsRef = useRef(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [enrichment, setEnrichment] = useState(null);
  const [selectedTitle, setSelectedTitle] = useState(initialDraft?.selectedTitle || null);
  const targetTypes = section === 'screen' ? ['film', 'television'] : [section];
  const titleSearch = useAddItemTitleSearch(accessToken, (match) => {
    setForm((current) => {
      const next = applyTitleMatch(current, match, selectedTitle);
      if (match.viewer_has_version && !fixedShelf && match.viewer_details) {
        return {
          ...next,
          title: match.viewer_details.title || next.title,
          year: formatFieldValueForInput('year', match.viewer_details.year),
          creator: formatFieldValueForInput('creator', match.viewer_details.creator),
          director: formatFieldValueForInput('director', match.viewer_details.director),
          description: formatFieldValueForInput('description', match.viewer_details.description),
          poster_url: formatFieldValueForInput('poster_url', match.viewer_details.poster_url),
          genres: formatFieldValueForInput('genres', match.viewer_details.genres),
          runtime: formatFieldValueForInput('runtime', match.viewer_details.runtime),
        };
      }
      return next;
    });
    setVersionMode('keep_existing');
    setSelectedTitle(match);
  }, {
    canonicalEnabled: canonicalTitlesAvailable && !importMode,
    canonicalPreview: canonicalTitlesPreview,
    targetTypes,
    fallbackProvider: section === 'screen' ? 'tmdb' : section === 'book' ? 'open-library' : section === 'game' ? 'rawg' : null,
    includeViewerState: !fixedShelf,
  });
  const titleSearchEnabled = Boolean(accessToken && !importMode && (
    section === 'screen' || (canonicalTitlesAvailable && (section === 'book' || section === 'game'))
  ));
  useEffect(() => {
    if (!importMode || !importInspection) return;
    const defaultSource = importInspection.has_canonical_defaults ? 'canonical_default' : 'source_snapshot';
    setImportMetadataSource(defaultSource);
    setImportVersionAction('keep_existing');
    const original = mediaForm(initialItem || {}, section === 'screen' ? 'film' : section);
    const next = buildImportForm(initialItem || {}, importInspection, {
      metadataSource: defaultSource,
      existingVersionAction: 'keep_existing',
    });
    setForm((current) => {
      const changes = detailChangesFromFormPayload(splitMediaChanges(current).descriptive, original);
      return { ...current, ...splitMediaChanges(next).descriptive, ...changes };
    });
  }, [importMode, importInspection?.source_media_item_id]);
  const applyImportSelection = (nextSource, nextAction) => {
    setImportMetadataSource(nextSource);
    setImportVersionAction(nextAction);
    if (!importInspection) return;
    const built = buildImportForm(initialItem || {}, importInspection, {
      metadataSource: nextSource,
      existingVersionAction: nextAction,
    });
    setForm((current) => ({
      ...built,
      notes: current.notes,
      format: current.format,
      platforms: current.platforms,
      owned: current.owned,
      star_rating: current.star_rating,
    }));
  };
  const loadingTitleDetails = Boolean(titleSearch.panel?.loading);
  const changeTitle = (title) => {
    titleSearch.dismiss();
    setForm((current) => ({ ...current, title }));
  };
  const clearMatch = () => {
    titleSearch.dismiss();
    if (!selectedTitle) return;
    setForm((current) => clearTitleMatch(current, selectedTitle));
    setSelectedTitle(null);
  };
  const changeScreenType = (event) => {
    const type = event.target.value;
    clearMatch();
    setForm((current) => ({ ...current, type }));
  };
  const canRate = !fixedShelf && !importMode;
  useEscape(onClose, !enrichment);
  const startEnrichment = (kind) => {
    const year = form.year === '' ? null : Number(form.year);
    if (year !== null && (!Number.isInteger(year) || year < 1000 || year > 3000)) {
      setError('Enter a year from 1000 to 3000 or leave it blank before enriching.');
      return;
    }
    setError('');
    titleSearch.dismiss();
    setEnrichment({ kind, item: {
      title: form.title.trim(), type: form.type, year,
      ...(selectedTitle?.book_work_id ? { book_work_id: selectedTitle.book_work_id } : {}),
      ...(selectedTitle?.rawg_game_id ? { rawg_game_id: selectedTitle.rawg_game_id } : {}),
    } });
  };
  const closeEnrichment = () => setEnrichment(null);
  const [loggingDestination, setLoggingDestination] = useState(null);
  useEffect(() => {
    if (!loggingAvailable) return;
    const controller = new AbortController();
    supabaseRpc('get_media_activity_destinations', { device_preview: activityPreview }, {
      accessToken, fresh: true, signal: controller.signal,
    }).then((result) => {
      if (!controller.signal.aborted) {
        setLoggingDestination({ accessToken, section, activityPreview, id: result?.defaults?.[section] });
      }
    }).catch(() => {});
    return () => controller.abort();
  }, [accessToken, section, loggingAvailable, activityPreview]);
  const currentLoggingDestination = loggingDestination?.accessToken === accessToken
    && loggingDestination?.section === section && loggingDestination.activityPreview === activityPreview;
  const loggingShelfId = currentLoggingDestination ? loggingDestination.id : initialDraft?.loggingShelfId;
  const loggingSelected = loggingAvailable && shelfIds.includes(loggingShelfId);
  const showLoggedDate = loggingSelected || shelves.some((shelf) => shelf.datedItems && shelfIds.includes(shelf.shelf_id));
  const namePlaceholder = section === 'screen' ? 'Name of film or show' : section === 'book' ? 'Name of book' : section === 'game' ? 'Name of video game' : `Name of ${terminology?.singular?.toLocaleLowerCase() || 'item'}`;
  const shelfOptions = (options) => options.map((shelf) => (
    <label className={shelfIds.includes(shelf.shelf_id) ? 'selected' : ''} key={shelf.shelf_id}>
      <input type="checkbox" checked={shelfIds.includes(shelf.shelf_id)} disabled={fixedShelf} onChange={() => setShelfIds((ids) => ids.includes(shelf.shelf_id) ? ids.filter((id) => id !== shelf.shelf_id) : [...ids, shelf.shelf_id])} />
      <span>{shelf.name}{fixedShelf ? ' · shared with you' : ''}</span>
    </label>
  ));
  const submit = async (event) => {
    event.preventDefault();
    if (submitted.current || loadingTitleDetails || shelvesLoading || shelvesError || importInspectionLoading || enrichment) return;
    const item = mediaFormPayload(form);
    if (!item) { setError('Enter a name. If supplied, year must be 1000–3000 and runtime must be a positive whole number.'); return; }
    if (!shelfIds.length || shelfIds.some((id) => !shelves.some((shelf) => shelf.shelf_id === id))) { setError('Choose at least one shelf.'); return; }
    const loggedOn = showLoggedDate ? normalizeLoggedDate(loggedDate) : null;
    if (showLoggedDate && loggedDate && !loggedOn) { setError('Enter a valid date.'); return; }
    if (loggedOn) item.logged_on = loggedOn;
    if (selectedTitle?.type === item.type) {
      if (selectedTitle.tmdb_id) item.external_ids = { tmdb: String(selectedTitle.tmdb_id) };
      if (selectedTitle.book_work_id) item.external_ids = {
        open_library_work: selectedTitle.book_work_id, open_library: 'OL' + selectedTitle.book_work_id,
      };
      if (selectedTitle.rawg_game_id) item.external_ids = {
        rawg_game: selectedTitle.rawg_game_id, rawg: selectedTitle.rawg_game_id,
      };
      if (!importMode && canonicalTitlesAvailable && selectedTitle.canonical_title_id) {
        item.canonical_title_id = selectedTitle.canonical_title_id;
        item.version_mode = fixedShelf ? 'keep_existing' : versionMode;
      }
    }
    if (canRate && form.star_rating !== null) item.star_rating = form.star_rating;
    submitted.current = true;
    setSaving(true); setError('');
    try { await onSave(item, shelfIds, priorityWatch, { form, loggedDate, selectedTitle, detailsOpen: optionalFieldsRef.current?.open, versionMode, importMetadataSource, importVersionAction, loggingShelfId: loggingSelected ? loggingShelfId : null }); }
    catch { submitted.current = false; setError('The media item could not be saved. Check the fields and try again.'); setSaving(false); }
  };
  return <><div className="modal-layer editor-layer add-media-layer" inert={Boolean(enrichment)}><form className="media-edit-dialog add-media-dialog" aria-label={importMode ? 'Import to Your Collection' : 'Add item'} onSubmit={submit} onInvalidCapture={(event) => {
    const optionalFields = event.target.closest('details');
    if (optionalFields) optionalFields.open = true;
  }}>
    <button className="close" type="button" onClick={onClose} aria-label="Close add item"><X /></button>
    {importMode && <>
      <span className="eyebrow">IMPORT FROM {sourceCollectionTitle.toUpperCase()}</span>
      <h2>Import to Your Collection</h2>
      <p className="dialog-intro">The source details are ready to use. Edit anything you like, then choose a shelf to save your own copy.</p>
    </>}
    {importMode && importInspection && (importInspection.has_canonical_defaults || importInspection.recipient_has_version) && <div className="canonical-notice-card" role="group" aria-label="Import metadata options">
      <div className="canonical-dotted-bar" aria-hidden="true" />
      <div className="canonical-notice-body">
        {importInspection.has_canonical_defaults && <fieldset className="canonical-choice-group">
          <legend>Metadata source</legend>
          <label><input type="radio" name="import-source" checked={importMetadataSource === 'canonical_default'} onChange={() => applyImportSelection('canonical_default', importVersionAction)} /><span><strong>Canonical title defaults</strong><small>Use shared catalogue details.</small></span></label>
          <label><input type="radio" name="import-source" checked={importMetadataSource === 'source_snapshot'} onChange={() => applyImportSelection('source_snapshot', importVersionAction)} /><span><strong>Snapshot from {sourceCollectionTitle}</strong><small>Copy their descriptive details only. Notes, ratings, ownership, format, and dates are never copied.</small></span></label>
        </fieldset>}
        {importInspection.recipient_has_version && <fieldset className="canonical-choice-group">
          <legend>You already have this title ({importInspection.recipient_entry_count} {importInspection.recipient_entry_count === 1 ? 'entry' : 'entries'})</legend>
          <label><input type="radio" name="import-version" checked={importVersionAction === 'keep_existing'} onChange={() => applyImportSelection(importMetadataSource, 'keep_existing')} /><span><strong>Keep my existing details</strong><small>Importing defaults or another member’s details will not reset your saved personal version.</small></span></label>
          <label><input type="radio" name="import-version" checked={importVersionAction === 'replace_existing'} onChange={() => applyImportSelection(importMetadataSource, 'replace_existing')} /><span><strong>Replace details across all my entries</strong><small>Updates all {importInspection.recipient_entry_count} existing {importInspection.recipient_entry_count === 1 ? 'entry' : 'entries'} and this new copy. Prior values remain recoverable in history.</small></span></label>
        </fieldset>}
      </div>
    </div>}
    {importMode && importInspectionLoading && <p className="canonical-loading-note" role="status">Checking canonical catalogue details…</p>}
    {titleSearchEnabled ? <AddItemTitleSearch title={form.title} onNameChange={changeTitle} placeholder={namePlaceholder}
      saving={saving} lookup={titleSearch} selected={selectedTitle} poster={form.poster_url} onClear={clearMatch}
      showViewerState={!fixedShelf} />
      : <label className="required-media-title"><span className="required-media-name">Name <span className="required-media-flag" aria-hidden="true">Required</span></span><input value={form.title} onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))} placeholder={namePlaceholder} required /></label>}
    {!importMode && canonicalTitlesAvailable && !fixedShelf && selectedTitle?.viewer_has_version && <div className="canonical-notice-card" role="group" aria-label="Existing personal version options">
      <div className="canonical-dotted-bar" aria-hidden="true" />
      <div className="canonical-notice-body">
        <fieldset className="canonical-choice-group">
          <legend>You already have this title ({selectedTitle.viewer_entry_count} {selectedTitle.viewer_entry_count === 1 ? 'entry' : 'entries'})</legend>
          <label><input type="radio" name="add-version-mode" checked={versionMode === 'keep_existing'} onChange={() => {
            setVersionMode('keep_existing');
            if (selectedTitle.viewer_details) {
              setForm((current) => ({
                ...current,
                title: selectedTitle.viewer_details.title || current.title,
                year: formatFieldValueForInput('year', selectedTitle.viewer_details.year),
                creator: formatFieldValueForInput('creator', selectedTitle.viewer_details.creator),
                director: formatFieldValueForInput('director', selectedTitle.viewer_details.director),
                description: formatFieldValueForInput('description', selectedTitle.viewer_details.description),
                poster_url: formatFieldValueForInput('poster_url', selectedTitle.viewer_details.poster_url),
                genres: formatFieldValueForInput('genres', selectedTitle.viewer_details.genres),
                runtime: formatFieldValueForInput('runtime', selectedTitle.viewer_details.runtime),
              }));
            }
          }} /><span><strong>Keep my existing details</strong><small>The new entry links to your current personal version.</small></span></label>
          <label><input type="radio" name="add-version-mode" checked={versionMode === 'replace_existing'} onChange={() => {
            setVersionMode('replace_existing');
            setForm((current) => applyTitleMatch(current, selectedTitle, null));
          }} /><span><strong>Replace across all my entries</strong><small>Applies these details to all {selectedTitle.viewer_entry_count} existing {selectedTitle.viewer_entry_count === 1 ? 'entry' : 'entries'} and this new copy.</small></span></label>
        </fieldset>
      </div>
    </div>}
    <details ref={optionalFieldsRef} className="optional-media-section" open={importMode || initialDraft?.detailsOpen}>
      <summary>
        <span className="eyebrow">{importMode ? 'Details & Destination' : 'Optional'}</span>
        <span className="optional-media-hint">{importMode ? 'The copied details are editable.' : 'Everything can be left blank.'}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </summary>
      <MediaDetailFields form={form} setForm={setForm} section={section} terminology={terminology} compact onScreenTypeChange={titleSearchEnabled ? changeScreenType : undefined} />
    </details>
    <div className="add-status-options">
      <MediaRatingAndOwnership form={form} setForm={setForm} canRate={canRate} saving={saving} />
      {section === 'screen' && <button type="button" className={cls('add-status-option priority', priorityWatch && 'active')} aria-pressed={priorityWatch} onClick={() => setPriorityWatch((current) => !current)}><span>{priorityWatch ? <Check size={12} /> : <Plus size={12} />}</span><strong>{priorityWatch ? 'Priority Watch' : 'Mark Priority Watch'}</strong></button>}
    </div>
    <fieldset className="shelf-picker" disabled={shelvesLoading}><legend>{fixedShelf ? 'Collaborative shelf' : 'Choose at least one shelf'} <span>Required</span></legend>{shelvesLoading
      ? <p className="shelf-picker-state">Loading your shelves…</p>
      : shelvesError
        ? <div className="shelf-picker-state error"><span>{shelvesError}</span>{onRetryShelves && <Button type="button" onClick={onRetryShelves}>Try Again</Button>}</div>
        : shelfLibraries ? (
          shelves.length ? <div className="import-shelf-groups">{shelfLibraries.map((library) => {
            const options = shelves.filter((shelf) => shelf.library_id === library.id);
            return options.length > 0 && <section key={library.id} aria-label={library.name}>
              <h3>{library.name}</h3>
              <div>{shelfOptions(options)}</div>
            </section>;
          })}</div> : <p className="shelf-picker-state">No compatible shelves in your collection.</p>
        ) : shelfOptions(shelves)}</fieldset>
    {showLoggedDate && <LoggedDateField value={loggedDate} onChange={setLoggedDate} todayValue={loggingSelected ? sydneyCalendarDay : undefined} />}
    {accessToken && section !== 'other' && form.poster_url && !selectedTitle && <img className="add-poster-preview" src={cardPosterUrl(form.poster_url)} alt="Draft poster" />}
    {error && <p className="auth-error">{error}</p>}
    <div className="add-media-footer">
      {accessToken && section !== 'other' && <div className="add-enrichment-actions">
        <Button className="quiet-button" icon={Search} disabled={!form.title.trim() || saving} onClick={() => startEnrichment('details')}>Enrich details</Button>
        <Button className="quiet-button" icon={Search} disabled={!form.title.trim() || saving} onClick={() => startEnrichment('poster')}>Enrich poster</Button>
      </div>}
      <div className="dialog-actions"><button type="button" className="text-button" onClick={onClose}>Cancel</button><Button type="submit" icon={importMode ? Download : Plus} disabled={saving || loadingTitleDetails || shelvesLoading || importInspectionLoading || Boolean(shelvesError) || !shelfIds.length}>{saving ? (importMode ? 'Importing…' : 'Adding…') : (importMode ? 'Import to Your Collection' : 'Add Item')}</Button></div>
    </div>
  </form></div>
    {enrichment?.kind === 'poster' && <DraftPosterReview item={enrichment.item} onClose={closeEnrichment} onLoad={() => searchDraftEnrichment(accessToken, 'poster', enrichment.item)} onChoose={(candidate) => { setForm((current) => ({ ...current, poster_url: candidate.poster_url })); closeEnrichment(); }} />}
    {enrichment?.kind === 'details' && <DetailEnrichmentDialog item={enrichment.item} draftForm={form} onClose={closeEnrichment} onLoad={() => searchDraftEnrichment(accessToken, 'details', enrichment.item)} onChoose={(changes) => { setForm((current) => ({ ...current, ...changes })); closeEnrichment(); }} />}
  </>;
}

function BulkImportDialog({ type, terminology, shelves, onClose, onImport }) {
  useEscape(onClose);
  const [text, setText] = useState('');
  const [shelfIds, setShelfIds] = useState(() => shelves[0]?.shelf_id ? [shelves[0].shelf_id] : []);
  const importTerms = bulkImportTerminology(type, terminology);
  const examples = { film: 'Arrival\nIkiru\nThe Godfather', television: 'Severance\nThe Bear\nAndor', book: 'The Left Hand of Darkness\nBeloved\nPiranesi', game: 'Disco Elysium\nPentiment\nHades' };
  const items = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((title) => ({ type, title }));

  return <div className="modal-layer editor-layer"><form className="media-edit-dialog bulk-import-dialog" onSubmit={(event) => { event.preventDefault(); if (!shelfIds.length || !items.length) return; onImport(shelfIds, items); }}>
    <button className="close" type="button" onClick={onClose} aria-label="Close bulk import"><X /></button><span className="eyebrow">BULK IMPORT</span><h2>Bulk Import {importTerms.heading}</h2><p className="dialog-intro">Add one title per line, then choose every shelf it belongs on.</p>
    <label className="bulk-import-input">One title per line<textarea autoFocus={shouldAutoFocusTextField()} rows="10" value={text} onChange={(event) => setText(event.target.value)} placeholder={examples[type]} /></label>
    <fieldset className="shelf-picker"><legend>Add to shelves</legend>{shelves.map((shelf) => <label className={shelfIds.includes(shelf.shelf_id) ? 'selected' : ''} key={shelf.shelf_id}><input type="checkbox" checked={shelfIds.includes(shelf.shelf_id)} onChange={() => setShelfIds((ids) => ids.includes(shelf.shelf_id) ? ids.filter((id) => id !== shelf.shelf_id) : [...ids, shelf.shelf_id])} /><span>{shelf.name}</span></label>)}</fieldset>
    <div className="dialog-actions"><button type="button" className="text-button" onClick={onClose}>Cancel</button><Button type="submit" icon={Plus} disabled={!items.length || !shelfIds.length}>{items.length ? `Import ${items.length} ${items.length === 1 ? importTerms.singular : importTerms.plural}` : 'Import'}</Button></div>
  </form></div>;
}

function EditMediaDialog({ item, showLoggedDate, allowSpoilers = false, canonicalTitlesAvailable = false, onLoadVersionContext, onClose, onSaveDetails, onSaveRating, ratingPending }) {
  const [form, setForm] = useState(() => mediaForm(item, item.type));
  const [savedForm, setSavedForm] = useState(form);
  const originalRating = useRef(form.star_rating);
  const [loggedDate, setLoggedDate] = useState(item.logged_on || '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [versionContext, setVersionContext] = useState(null);
  const ratingChanged = Boolean(onSaveRating && (form.star_rating !== originalRating.current
    || (versionContext?.has_rating_conflict && form.star_rating !== null)));
  useEscape(onClose, !saving);

  useEffect(() => {
    if (!canonicalTitlesAvailable || !onLoadVersionContext) return;
    let open = true;
    onLoadVersionContext().then((ctx) => { if (open) setVersionContext(ctx || null); }).catch(() => { if (open) setVersionContext(null); });
    return () => { open = false; };
  }, [item.database_id, canonicalTitlesAvailable]);

  const savedDetailsPayload = mediaFormPayload(savedForm) || {};

  const submit = async (event) => {
    event.preventDefault();
    if (saving || (ratingChanged && ratingPending)) return;
    const details = mediaFormPayload(form);
    if (!details) {
      setError('Enter a title, a whole year from 1000–3000, and a positive whole runtime.');
      return;
    }
    const changes = detailChangesFromFormPayload(details, savedDetailsPayload);
    const spoiler = Boolean(details.notes && form.notes_spoiler);
    if (allowSpoilers && spoiler !== savedForm.notes_spoiler) changes.notes_spoiler = spoiler;
    if (showLoggedDate) {
      const loggedOn = normalizeLoggedDate(loggedDate);
      if (loggedDate && !loggedOn) { setError('Enter a valid date.'); return; }
      if (loggedOn !== (item.logged_on ?? null)) changes.logged_on = loggedOn;
    }
    setSaving(true);
    setError('');
    let detailsSaved = false;
    let savingRating = false;
    try {
      if (Object.keys(changes).length) {
        await onSaveDetails(changes);
        setSavedForm(form);
        detailsSaved = true;
      }
      if (ratingChanged) {
        savingRating = true;
        await onSaveRating(form.star_rating);
      }
      onClose();
    } catch {
      if (savingRating) setError(`${detailsSaved ? 'Details saved. ' : ''}The star rating could not be saved. Try again.`);
      else setError('The details could not be saved. Try again.');
    } finally {
      setSaving(false);
    }
  };

  const resetField = async (field) => {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await onSaveDetails({}, { success: `${DESCRIPTIVE_FIELD_LABELS[field] || field} reset to canonical default.` }, { resetFields: [field] });
      onClose();
    } catch {
      setError('That field could not be reset. Try again.');
      setSaving(false);
    }
  };

  const resetAllOverrides = async () => {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await onSaveDetails({}, { success: 'All details reset to canonical defaults.' }, { resetAllOverrides: true });
      onClose();
    } catch {
      setError('Details could not be reset. Try again.');
      setSaving(false);
    }
  };

  const isOwnerShared = versionContext?.scope === 'owner';
  const entryCount = Number(versionContext?.total_entry_count) || 1;
  const unresolvedFields = Array.isArray(versionContext?.unresolved_fields) ? versionContext.unresolved_fields : [];
  const overriddenFields = Array.isArray(versionContext?.overridden_fields) ? versionContext.overridden_fields : [];

  return <div className="modal-layer editor-layer">
    <form className="media-edit-dialog" onSubmit={submit}>
      <button className="close" type="button" onClick={onClose} disabled={saving} aria-label="Close editor"><X /></button>
      <span className="eyebrow">MEDIA DETAILS</span><h2>Edit {cleanImportedMediaTitle(item.title)}</h2>
      {versionContext && <div className="canonical-notice-card canonical-edit-scope" role="status">
        <div className="canonical-dotted-bar" aria-hidden="true" />
        <div className="canonical-notice-body">
          {isOwnerShared
            ? <p>Descriptive details apply across all <strong>{entryCount}</strong> of your {entryCount === 1 ? 'entry' : 'entries'} for this title. Notes, ownership, format, platforms, and date stay on this entry.</p>
            : <p>This edit applies to this contributed entry only and does not change the owner’s shared personal version.</p>}
          {isOwnerShared && unresolvedFields.length > 0 && <p className="canonical-conflict-note">Unresolved legacy differences preserved per copy: {unresolvedFields.map((field) => DESCRIPTIVE_FIELD_LABELS[field] || field).join(', ')}. Editing a field resolves only that field across your entries.</p>}
          {isOwnerShared && versionContext.has_rating_conflict && <p className="canonical-conflict-note">Unresolved legacy rating differences across your copies ({(versionContext.conflicting_ratings || []).map((entry) => `${entry.library_name || 'Library'}: ${entry.star_rating ?? 'unrated'}`).join(', ')}). Saving a rating sets one personal rating across all entries.</p>}
          {isOwnerShared && versionContext.is_canonical && overriddenFields.length > 0 && <div className="canonical-reset-row">
            <span>Customised fields:</span>
            {overriddenFields.map((field) => <button type="button" className="text-button" disabled={saving} key={field} onClick={() => void resetField(field)}>Reset {DESCRIPTIVE_FIELD_LABELS[field] || field}</button>)}
            <button type="button" className="text-button canonical-reset-all" disabled={saving} onClick={() => void resetAllOverrides()}>Reset all to canonical defaults</button>
          </div>}
        </div>
      </div>}
      <div className="media-edit-grid">
        <label className="full">Name<input value={form.title} onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))} required /></label>
      </div>
      <div className="add-status-options"><MediaRatingAndOwnership form={form} setForm={setForm} canRate={Boolean(onSaveRating)} saving={saving} ratingPending={ratingPending} /></div>
      {showLoggedDate && <LoggedDateField value={loggedDate} onChange={setLoggedDate} />}
      <MediaDetailFields form={form} setForm={setForm} section={mediaSection(item)}
        allowSpoilers={allowSpoilers} protectNote={savedForm.notes_spoiler} />
      {error && <p className="auth-error">{error}</p>}
      <div className="dialog-actions edit-media-actions"><button type="button" className="text-button" onClick={onClose} disabled={saving}>Cancel</button><Button type="submit" icon={Check} disabled={saving || (ratingChanged && ratingPending)}>{saving ? 'Saving…' : 'Save Changes'}</Button></div>
    </form>
  </div>;
}

function CanonicalDefaultsDialog({ item, onLoadVersionContext, onSave, onClose }) {
  const [form, setForm] = useState(null);
  const [titleId, setTitleId] = useState(item.canonical_title_id || null);
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEscape(onClose, !saving);

  useEffect(() => {
    let open = true;
    const load = onLoadVersionContext ? onLoadVersionContext() : Promise.resolve(null);
    load.then((ctx) => {
      if (!open) return;
      if (!ctx?.is_canonical || !ctx?.canonical_defaults) {
        setError('This entry is not linked to a verified canonical title.');
      } else {
        const d = ctx.canonical_defaults;
        setTitleId(ctx.title_id);
        setForm({
          title: d.title || '',
          year: d.year ?? '',
          creator: d.creator || '',
          director: d.director || '',
          description: d.description || '',
          poster_url: d.poster_url || '',
          genres: Array.isArray(d.genres) ? d.genres.join(', ') : '',
          runtime: d.runtime ?? '',
          alternate_titles: Array.isArray(d.alternate_titles) ? d.alternate_titles.join('\n') : '',
        });
      }
    }).catch(() => {
      if (open) setError('Canonical defaults could not be loaded.');
    }).finally(() => {
      if (open) setLoading(false);
    });
    return () => { open = false; };
  }, [item.database_id]);

  const submit = async (event) => {
    event.preventDefault();
    if (saving || !form || !titleId) return;
    const payload = buildCanonicalDefaultsPayload(form);
    if (!payload) {
      setError('Enter a non-empty title, a valid 4-digit year, and a positive whole runtime.');
      return;
    }
    if (!reason.trim()) {
      setError('Enter a brief reason for this canonical update.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave(titleId, payload, reason.trim());
      onClose();
    } catch (saveError) {
      setError(saveError?.message || 'Canonical defaults could not be saved.');
      setSaving(false);
    }
  };

  const set = (name) => (event) => setForm((current) => ({ ...current, [name]: event.target.value }));

  return createPortal(<div className="modal-layer editor-layer">
    <form className="media-edit-dialog canonical-defaults-dialog" onSubmit={submit}>
      <button className="close" type="button" onClick={onClose} disabled={saving} aria-label="Close canonical defaults editor"><X /></button>
      <span className="eyebrow">ADMIN · CANONICAL DEFAULTS</span>
      <h2>Edit Shared Catalogue Entry</h2>
      <p className="dialog-intro">Changes affect only fields where members have not saved their own personal overrides. Individual collections and legacy rows are never overwritten.</p>
      {loading && <p className="canonical-loading-note" role="status">Loading canonical defaults…</p>}
      {form && <div className="media-edit-grid">
        <label className="full">Title<input value={form.title} onChange={set('title')} required /></label>
        <label>Year<input type="number" min="1000" max="9999" value={form.year} onChange={set('year')} /></label>
        <label>Runtime (minutes)<input type="number" min="1" value={form.runtime} onChange={set('runtime')} /></label>
        <label>Director<input value={form.director} onChange={set('director')} /></label>
        <label>Creator<input value={form.creator} onChange={set('creator')} /></label>
        <label className="full">Genres (comma separated)<input value={form.genres} onChange={set('genres')} /></label>
        <label className="full">Poster URL<input type="url" value={form.poster_url} onChange={set('poster_url')} placeholder="https://…" /></label>
        <label className="full">Description<textarea rows={3} value={form.description} onChange={set('description')} /></label>
        <label className="full">Alternate titles (one per line)<textarea rows={2} value={form.alternate_titles} onChange={set('alternate_titles')} /></label>
        <label className="full">Reason for change<input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="e.g. Correct original release year" required /></label>
      </div>}
      {error && <p className="auth-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="text-button" onClick={onClose} disabled={saving}>Cancel</button>
        <Button type="submit" icon={Check} disabled={loading || saving || !form}>{saving ? 'Saving…' : 'Save Canonical Defaults'}</Button>
      </div>
    </form>
  </div>, document.body);
}

function ClubEditorDialog({ club, onClose, onSave }) {
  useEscape(onClose);
  const [name, setName] = useState(club?.name || '');
  return <div className="modal-layer editor-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><form className="media-edit-dialog club-editor-dialog" onSubmit={(event) => { event.preventDefault(); if (!name.trim()) return; onSave(name.trim()); onClose(); }}>
    <button className="close" type="button" onClick={onClose} aria-label="Close club editor"><X /></button>
    <span className="eyebrow">ADMIN ONLY</span><h2>{club ? 'Rename Club' : 'Create a Club'}</h2>
    <label>Club name<input autoFocus={shouldAutoFocusTextField()} value={name} maxLength="80" onChange={(event) => setName(event.target.value)} required /></label>
    <div className="dialog-actions"><button className="text-button" type="button" onClick={onClose}>Cancel</button><Button type="submit" icon={club ? Pencil : Plus} disabled={!name.trim()}>{club ? 'Save Club' : 'Create Club'}</Button></div>
  </form></div>;
}

function ClubMembershipDialog({ user, clubs, onClose, onSave }) {
  useEscape(onClose);
  const [selected, setSelected] = useState(() => clubs.filter((club) => club.member_ids.includes(user.id)).map((club) => club.id));
  const toggle = (clubId) => setSelected((current) => current.includes(clubId) ? current.filter((id) => id !== clubId) : [...current, clubId]);
  return <div className="modal-layer editor-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section className="media-edit-dialog club-membership-dialog">
    <button className="close" onClick={onClose} aria-label="Close club membership"><X /></button>
    <span className="eyebrow">ADMIN ONLY</span><h2>{user.display_name}</h2>
    <p className="dialog-intro">Choose which private circles can share collections with this member.</p>
    <div className="club-membership-list">{clubs.map((club) => <label key={club.id}><input type="checkbox" checked={selected.includes(club.id)} onChange={() => toggle(club.id)} /><span><b>{club.name}</b><small>{club.member_ids.length} member{club.member_ids.length === 1 ? '' : 's'}</small></span></label>)}{!clubs.length && <Empty>Create a club first.</Empty>}</div>
    <div className="dialog-actions"><button className="text-button" onClick={onClose}>Cancel</button><Button icon={Check} onClick={() => { onSave(selected); onClose(); }}>Save Clubs</Button></div>
  </section></div>;
}

function AdminUsers({ accessToken, clubs, onClubsChange, mainWatchlistClubId, onMainWatchlistClubChange, requestConfirmation, onClose, onUsersChanged }) {
  const [users, setUsers] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [clubEditor, setClubEditor] = useState(null);
  const [membershipUser, setMembershipUser] = useState(null);
  useEscape(onClose, !clubEditor && !membershipUser);
  const load = () => listProfiles(accessToken).then(setUsers).catch(() => setError('Could not load users.'));
  useEffect(() => { load(); }, []);
  const actions = { approve: approveProfile, reject: rejectProfile, deactivate: deactivateProfile, restore: restoreProfile };
  const act = async (type, user) => {
    if (type === 'deactivate' && !window.confirm(`Deactivate ${user.display_name}? Their library will disappear publicly but all data will be retained.`)) return;
    setBusy(user.id); setError('');
    try { await actions[type](accessToken, user.id); await load(); await onUsersChanged?.(); }
    catch { setError('That user could not be updated.'); }
    finally { setBusy(''); }
  };
  const saveClub = (name) => {
    const existing = clubEditor?.id ? clubEditor : null;
    const previous = [...clubs];
    if (existing) {
      onClubsChange(clubs.map((club) => club.id === existing.id ? { ...club, name } : club));
      renameClub(accessToken, existing.id, name).then(() => onUsersChanged?.()).catch(() => { onClubsChange(previous); setError('That club name could not be saved.'); });
      return;
    }
    const temporaryId = `optimistic-club-${Date.now()}`;
    onClubsChange([...clubs, { id: temporaryId, name, member_ids: [], optimistic: true }]);
    createClub(accessToken, name).then((created) => { onClubsChange([...previous, created]); }).catch(() => { onClubsChange(previous); setError('That club could not be created. Try a different name.'); });
  };
  const saveMemberships = (user, clubIds) => {
    const previous = clubs.map((club) => ({ ...club, member_ids: [...club.member_ids] }));
    const next = clubs.map((club) => ({ ...club, member_ids: clubIds.includes(club.id) ? unique([...club.member_ids, user.id]) : club.member_ids.filter((id) => id !== user.id) }));
    onClubsChange(next);
    setUserClubs(accessToken, user.id, clubIds).then(() => onUsersChanged?.()).catch(() => { onClubsChange(previous); setError(`${user.display_name}’s clubs could not be saved.`); });
  };
  const removeClub = (club) => requestConfirmation({ title: `Delete ${club.name}?`, message: 'Members will keep their collections, but this private circle will be removed.', confirmLabel: 'Delete Club', tone: 'danger', optimistic: true, onConfirm: async () => {
    const previous = [...clubs];
    onClubsChange(clubs.filter((row) => row.id !== club.id));
    if (mainWatchlistClubId === club.id) onMainWatchlistClubChange('');
    try { await deleteClub(accessToken, club.id); await onUsersChanged?.(); }
    catch (deleteError) { onClubsChange(previous); setError(`${club.name} could not be deleted.`); throw deleteError; }
  } });
  return <div className="modal-layer"><section className="media-edit-dialog admin-users-dialog"><button className="close" onClick={onClose}><X /></button><span className="eyebrow">ADMIN</span><h2>User Management</h2><p className="dialog-intro">Approve members, manage private clubs and choose your Main Watchlist view.</p>{error && <p className="auth-error">{error}</p>}
    <section className="admin-club-panel"><div className="admin-club-heading"><span><b>Clubs</b><small>Private sharing circles</small></span><Button className="quiet-button" icon={Plus} onClick={() => setClubEditor({})}>New Club</Button></div>
      <label className="admin-main-club-view"><span><b>Main Watchlist View</b><small>Only changes what you see on this device.</small></span><select value={mainWatchlistClubId} onChange={(event) => onMainWatchlistClubChange(event.target.value)}><option value="">All clubs</option>{clubs.filter((club) => !club.optimistic).map((club) => <option value={club.id} key={club.id}>{club.name}</option>)}</select></label>
      <div className="club-chip-list">{clubs.map((club) => <span className={cls('admin-club-chip', club.optimistic && 'is-optimistic')} key={club.id}><Users size={13} /><b>{club.name}</b><small>{club.member_ids.length}</small>{!club.optimistic && <><button onClick={() => setClubEditor(club)} aria-label={`Rename ${club.name}`}><Pencil size={12} /></button><button onClick={() => removeClub(club)} aria-label={`Delete ${club.name}`}><X size={12} /></button></>}</span>)}{!clubs.length && <small className="no-clubs">No clubs yet.</small>}</div>
    </section>
    <div className="user-list">{users.map((user) => {
    const status = user.deactivated_at ? 'Deactivated' : user.approved_at ? 'Approved' : user.rejected_at ? 'Rejected' : 'Pending';
    const clubCount = clubs.filter((club) => club.member_ids.includes(user.id)).length;
    return <div className={cls('user-row', user.deactivated_at && 'deactivated')} key={user.id}><span><b>{user.display_name}</b><small>@{user.username}</small></span><span className="user-status">{status}</span>{user.approved_at && !user.deactivated_at && <Button className="quiet-button user-clubs-button" icon={Users} onClick={() => setMembershipUser(user)}>Clubs{clubCount ? ` · ${clubCount}` : ''}</Button>}{!user.approved_at && !user.rejected_at && <><Button disabled={busy === user.id} onClick={() => act('approve', user)}>Approve</Button><Button disabled={busy === user.id} onClick={() => act('reject', user)}>Reject</Button></>}{user.approved_at && user.role !== 'admin' && !user.deactivated_at && <Button className="quiet-button" disabled={busy === user.id} onClick={() => act('deactivate', user)}>Deactivate</Button>}{user.deactivated_at && <Button disabled={busy === user.id} onClick={() => act('restore', user)}>Restore library</Button>}</div>;
  })}</div></section>{clubEditor && <ClubEditorDialog club={clubEditor.id ? clubEditor : null} onClose={() => setClubEditor(null)} onSave={saveClub} />}{membershipUser && <ClubMembershipDialog user={membershipUser} clubs={clubs.filter((club) => !club.optimistic)} onClose={() => setMembershipUser(null)} onSave={(clubIds) => saveMemberships(membershipUser, clubIds)} />}</div>;
}
