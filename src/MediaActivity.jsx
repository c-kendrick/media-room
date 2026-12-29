import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronDown, History, Plus, X } from 'lucide-react';
import { LoggedDateField } from './LoggedDateField.jsx';
import { sydneyCalendarDay } from './home-update.js';
import { formatLoggedDate } from './logged-date.js';
import { libraryTypeForMedia } from './library-system.js';
import { mediaActivityActions, mediaActivityDate } from './media-activity.js';
import './media-activity.css';

const historyPageSize = 8;

const defaultActivities = {
  film: 'watched',
  television: 'watched',
  book: 'reading_finished',
  game: 'played',
};

const repeatActivities = {
  watched: { activity: 'rewatched', prior: ['watched', 'rewatched'] },
  reading_finished: { activity: 'reread', prior: ['reading_finished', 'reread'] },
  played: { activity: 'replayed', prior: ['played', 'completed', 'replayed'] },
};

function suggestedActivity(type, events) {
  const initial = defaultActivities[type];
  const repeat = repeatActivities[initial];
  return repeat && events.some((event) => repeat.prior.includes(event.activity_type)) ? repeat.activity : initial;
}

function ActivityHistory({ actions, events }) {
  const [limit, setLimit] = useState(historyPageSize);
  return <details className="log-item-history">
    <summary><History size={15} aria-hidden="true" />Your activity history<ChevronDown size={14} aria-hidden="true" /></summary>
    {events.length === 0 ? <p>Nothing recorded for this title yet.</p> : <>
      <ul>
        {events.slice(0, limit).map((event) => {
          const recordedDay = sydneyCalendarDay(new Date(event.recorded_at));
          return <li key={event.id}>
            <strong>{actions.find(([value]) => value === event.activity_type)?.[2] || 'Activity recorded'}</strong>
            {event.occurred_on && <time dateTime={event.occurred_on}>{formatLoggedDate(event.occurred_on)}</time>}
            {recordedDay !== event.occurred_on && <small>Logged <time dateTime={recordedDay}>{formatLoggedDate(recordedDay)}</time></small>}
          </li>;
        })}
      </ul>
      {limit < events.length && <button type="button" className="text-button" onClick={() => setLimit(limit + historyPageSize)}>Show more</button>}
    </>}
  </details>;
}

export function containLogDialogFocus(event) {
  if (event.key !== 'Tab') return;
  const controls = [...event.currentTarget.querySelectorAll('button:not(:disabled), select:not(:disabled), input:not(:disabled), textarea:not(:disabled), a[href], summary')]
    .filter((control) => control.getClientRects().length > 0 && control.tabIndex !== -1);
  const first = controls[0];
  const last = controls.at(-1);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}

export default function LogItemDialog({
  item, title = item.title, sourceShelf, library, libraries = [], shelves = [], onClose,
  onLoad, onSave, onAssign, onCreateShelf, onLoadShelves, renderCreateShelf, useDialogEscape, canRecord,
  librariesLoading, onRetryLibraries, replaceHistoryEntry,
}) {
  const titleId = useId();
  const activityId = useId();
  const libraryId = useId();
  const closeButton = useRef(null);
  const assignButton = useRef(null);
  const createButton = useRef(null);
  const pendingSave = useRef(null);
  const mutating = useRef(false);
  const loadActivity = useRef(onLoad);
  const loadShelves = useRef(onLoadShelves);
  loadActivity.current = onLoad;
  loadShelves.current = onLoadShelves;

  const actions = mediaActivityActions(item.type);
  const compatibleLibraries = libraries.filter((entry) =>
    !entry.deleted_at && entry.type === libraryTypeForMedia(item.type));
  const currentLibrary = compatibleLibraries.find((entry) => entry.id === library?.id)
    || compatibleLibraries.find((entry) => entry.protected) || compatibleLibraries[0];

  const [state, setState] = useState(null);
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [error, setError] = useState('');
  const [activity, setActivity] = useState('');
  const [date, setDate] = useState(sydneyCalendarDay);
  const [removeSource, setRemoveSource] = useState(true);
  const [placeDestination, setPlaceDestination] = useState(true);
  const [destination, setDestination] = useState(null);
  const [picker, setPicker] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createdShelf, setCreatedShelf] = useState(null);
  const [choiceLibraryId, setChoiceLibraryId] = useState('');
  const [changingLibrary, setChangingLibrary] = useState(false);
  const [shelfResult, setShelfResult] = useState(null);
  const [shelfAttempt, setShelfAttempt] = useState(0);
  const [selectedShelfId, setSelectedShelfId] = useState('');
  const [busy, setBusy] = useState(false);

  const validDate = mediaActivityDate(date);
  const active = canRecord && state?.recording_active;
  const chosenActivity = activity || suggestedActivity(item.type, state?.events || []);
  const destinationId = destination?.id || destination?.shelf_id;
  const sameShelf = Boolean(sourceShelf && placeDestination && sourceShelf.shelf_id === destinationId);
  const choiceLibrary = compatibleLibraries.find((entry) => entry.id === choiceLibraryId) || currentLibrary;
  const resultForLibrary = shelfResult?.libraryId === choiceLibrary?.id ? shelfResult : null;
  const options = (resultForLibrary?.shelves || shelves)
    .filter((entry) => !entry.deleted_at && !entry.virtual && entry.library_id === choiceLibrary?.id);

  useDialogEscape(close, !creating, picker || busy, replaceHistoryEntry);

  useEffect(() => {
    let ignore = false;
    async function load() {
      try {
        const result = await loadActivity.current();
        if (ignore) return;
        setState(result);
        setDestination(result.destination || null);
      } catch {
        if (!ignore) setLoadError(true);
      }
    }
    void load();
    return () => { ignore = true; };
  }, [item.database_id, loadAttempt, canRecord]);

  useEffect(() => {
    if (!picker || !choiceLibrary?.id || !loadShelves.current) return undefined;
    let ignore = false;
    const id = choiceLibrary.id;
    async function load() {
      try {
        const result = await loadShelves.current(id);
        if (!ignore) setShelfResult({ libraryId: id, shelves: result });
      } catch {
        if (!ignore) setShelfResult({ libraryId: id, error: true });
      }
    }
    void load();
    return () => { ignore = true; };
  }, [picker, choiceLibrary?.id, shelfAttempt]);

  useEffect(() => {
    const previouslyFocused = document.activeElement;
    closeButton.current?.focus();
    return () => {
      requestAnimationFrame(() => {
        if (previouslyFocused instanceof HTMLElement && previouslyFocused !== document.body && previouslyFocused.isConnected) previouslyFocused.focus();
        else document.querySelector('.drawer-feature-actions [data-log-item]')?.focus();
      });
    };
  }, []);

  function focusAfterRender(ref) {
    requestAnimationFrame(() => ref.current?.focus());
  }

  function closePicker() {
    setPicker(false);
    setError('');
    focusAfterRender(assignButton);
  }

  function close() {
    if (mutating.current) return;
    if (picker) closePicker();
    else onClose();
  }

  function showPicker() {
    setChoiceLibraryId(currentLibrary?.id || '');
    setSelectedShelfId(destination?.library_id === currentLibrary?.id ? destinationId || '' : '');
    setChangingLibrary(false);
    setShelfResult(null);
    setPicker(true);
    setError('');
    focusAfterRender(closeButton);
  }

  function showCreate() {
    setChoiceLibraryId(currentLibrary?.id || '');
    setError('');
    setCreating(true);
  }

  function closeCreate() {
    setCreatedShelf(null);
    setCreating(false);
    focusAfterRender(createButton);
  }

  async function assignShelf(id, knownShelf) {
    const result = await onAssign(id);
    const assigned = result?.destination || result?.shelves?.find((shelf) => shelf.id === id);
    setDestination(assigned ? { ...knownShelf, ...assigned } : knownShelf);
    setPlaceDestination(true);
  }

  async function assign() {
    if (!active || !selectedShelfId || mutating.current) return;
    mutating.current = true;
    setBusy(true);
    setError('');
    try {
      await assignShelf(selectedShelfId, options.find((entry) => entry.shelf_id === selectedShelfId));
      closePicker();
    } catch {
      setError('The destination shelf could not be assigned. Choose a shelf and try again.');
    } finally {
      mutating.current = false;
      setBusy(false);
    }
  }

  async function create(values) {
    if (!active || !choiceLibrary || mutating.current) throw new Error('Shelf setup is currently unavailable.');
    mutating.current = true;
    try {
      const shelf = createdShelf || await onCreateShelf(choiceLibrary.id, values);
      setCreatedShelf(shelf);
      try {
        await assignShelf(shelf.shelf_id || shelf.id, shelf);
      } catch {
        throw new Error('The shelf was created, but could not be assigned. Try again to assign it.');
      }
      closeCreate();
    } finally {
      mutating.current = false;
    }
  }

  async function save(event) {
    event.preventDefault();
    if (mutating.current || !active || (date && !validDate)) return;
    const payload = {
      activity: chosenActivity,
      date: validDate,
      removeShelfId: removeSource && !sameShelf ? sourceShelf?.shelf_id || null : null,
      destinationShelfId: placeDestination ? destinationId || null : null,
    };
    const attempt = JSON.stringify(payload);
    if (pendingSave.current?.attempt !== attempt) pendingSave.current = { attempt, id: crypto.randomUUID() };
    mutating.current = true;
    setBusy(true);
    setError('');
    try {
      await onSave({ ...payload, requestId: pendingSave.current.id });
      onClose();
    } catch (error) {
      setError(payload.destinationShelfId && ['P0002', '22023'].includes(error?.code)
        ? 'The destination shelf could not be used. Untick it or assign another shelf, then try again.'
        : 'The item could not be logged. Try again.');
    } finally {
      mutating.current = false;
      setBusy(false);
    }
  }

  return <>
    <div className="modal-layer editor-layer log-item-layer" inert={creating}
      onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <section className="media-edit-dialog add-media-dialog log-item-dialog" role="dialog" aria-modal="true"
        aria-labelledby={titleId} onKeyDown={containLogDialogFocus}>
        <button ref={closeButton} type="button" className="close" aria-label={picker ? 'Back to Log Item' : 'Close Log Item'} disabled={busy} onClick={close}><X /></button>
        <span className="eyebrow">{picker ? 'LOGGING DESTINATION' : 'LOG ITEM'}</span>
        <h2 id={titleId}>{picker ? 'Assign logged shelf' : title}</h2>
        {picker ? <div className="log-item-picker">
          {choiceLibrary && <div className="log-item-library">
            {changingLibrary ? <label htmlFor={libraryId}>Library<select autoFocus id={libraryId} value={choiceLibrary.id}
              disabled={busy} onChange={(event) => {
                setChoiceLibraryId(event.target.value);
                setSelectedShelfId('');
                setShelfResult(null);
                setError('');
              }}>
              {compatibleLibraries.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select></label> : <div><span>Library</span><strong>{choiceLibrary.name}</strong></div>}
            {compatibleLibraries.length > 1 && !changingLibrary && <button type="button" className="text-button" disabled={busy} onClick={() => setChangingLibrary(true)}>Change Library</button>}
          </div>}
          {!choiceLibrary ? <p role="status" className="shelf-picker-state">{librariesLoading ? 'Loading libraries…' : 'No compatible libraries could be loaded.'}
            {!librariesLoading && onRetryLibraries && <button type="button" className="text-button" onClick={onRetryLibraries}>Try again</button>}
          </p> : loadShelves.current && !resultForLibrary && options.length === 0 ? <p role="status" className="shelf-picker-state">Loading shelves…</p>
            : resultForLibrary?.error && options.length === 0 ? <p role="status" className="shelf-picker-state error">
              Shelves could not be loaded. <button type="button" className="text-button" onClick={() => { setShelfResult(null); setShelfAttempt(shelfAttempt + 1); }}>Try again</button>
            </p>
            : options.length > 0 ? <label className="log-item-shelf-list">Existing shelf
              <select value={options.some((entry) => entry.shelf_id === selectedShelfId) ? selectedShelfId : ''} disabled={busy}
                onChange={(event) => setSelectedShelfId(event.target.value)}>
                <option value="">Choose a shelf</option>
                {options.map((entry) => <option key={entry.shelf_id} value={entry.shelf_id}>{entry.name}</option>)}
              </select>
            </label> : <p className="shelf-picker-state">This library has no shelves yet.</p>}
          {!active && <p className="log-item-note">Shelf setup is currently unavailable.</p>}
          {error && <p className="auth-error" role="alert">{error}</p>}
          <div className="dialog-actions log-item-picker-actions">
            <button type="button" className="text-button log-item-back" onClick={closePicker} disabled={busy}><ArrowLeft size={15} aria-hidden="true" />Back</button>
            <button type="button" className="button" disabled={!active || !options.some((entry) => entry.shelf_id === selectedShelfId) || busy} onClick={assign}>
              <Check size={15} aria-hidden="true" />{busy ? 'Assigning…' : 'Assign Shelf'}
            </button>
          </div>
        </div> : <form onSubmit={save}>
          <p className="log-item-action-name">{actions.find(([value]) => value === chosenActivity)?.[2]}</p>
          {loadError ? <p className="shelf-picker-state error" role="status">Logging details could not be loaded.
            <button type="button" className="text-button" onClick={() => { setLoadError(false); setLoadAttempt(loadAttempt + 1); }}>Try again</button>
          </p> : !state ? <p className="log-item-note" role="status">Loading logging details…</p> :
            !active && <p className="log-item-note" role="status">Logging is currently unavailable.</p>}
          <fieldset className="optional-media-section log-item-optional" disabled={busy}>
            <legend>Optional</legend>
            <LoggedDateField label="Date logged" showOptional={false} todayValue={sydneyCalendarDay} value={date} onChange={setDate} />
            {date && !validDate && <p className="auth-error" role="alert">Enter a valid date on or before today.</p>}
            <div className="log-item-placement">
              {sourceShelf && <label className="log-item-check">
                <input type="checkbox" checked={removeSource && !sameShelf} disabled={sameShelf} onChange={(event) => setRemoveSource(event.target.checked)} />
                <span>Remove from <strong>{sourceShelf.name}</strong></span>
              </label>}
              <div className={`log-item-destination${destination ? ' is-assigned' : ''}`}>
                {destination && <label className="log-item-check">
                  <input type="checkbox" checked={placeDestination} onChange={(event) => setPlaceDestination(event.target.checked)} />
                  <span>Place in <strong>{destination.name}</strong></span>
                </label>}
                <div className="log-item-destination-actions">
                  <button ref={createButton} type="button" className={destination ? 'text-button' : 'drawer-social-trigger'}
                    aria-haspopup="dialog" disabled={!renderCreateShelf} onClick={showCreate}><Plus size={15} aria-hidden="true" />Create logged shelf</button>
                  <button ref={assignButton} type="button" className={destination ? 'text-button' : 'drawer-social-trigger'}
                    onClick={showPicker}>Assign logged shelf</button>
                </div>
              </div>
              {placeDestination && destination?.datedItems && destination.dateOrder === 'manual' && (
                <p className="log-item-note">This shelf uses manual order. To place logs by date, choose a direction in Arrange Shelf and save.</p>
              )}
              {sameShelf && <p className="log-item-note">The item will stay on {sourceShelf.name}.</p>}
            </div>
          </fieldset>
          <details className="log-item-history log-item-more-actions">
            <summary>Change activity<ChevronDown size={14} aria-hidden="true" /></summary>
            <label htmlFor={activityId}>Activity<select id={activityId} value={chosenActivity} disabled={busy} onChange={(event) => setActivity(event.target.value)}>
              {actions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></label>
          </details>
          {state && <ActivityHistory actions={actions} events={state.events || []} />}
          {error && <p className="auth-error" role="alert">{error}</p>}
          <div className="dialog-actions">
            <button type="button" className="text-button" disabled={busy} onClick={close}>Cancel</button>
            <button type="submit" className="button" disabled={!active || busy || Boolean(date && !validDate)}>
              <Check size={15} aria-hidden="true" />{busy ? 'Logging…' : 'Confirm'}
            </button>
          </div>
        </form>}
      </section>
    </div>
    {creating && renderCreateShelf({ library: choiceLibrary, libraries: compatibleLibraries, onChangeLibrary: setChoiceLibraryId,
      librariesLoading, onRetryLibraries, pendingAssignment: Boolean(createdShelf),
      canCreate: Boolean(active && choiceLibrary), onClose: closeCreate, onCreate: create })}
  </>;
}
