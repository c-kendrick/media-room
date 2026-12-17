import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, History } from 'lucide-react';
import { LoggedDateField } from './LoggedDateField.jsx';
import { sydneyCalendarDay } from './home-update.js';
import { formatLoggedDate } from './logged-date.js';
import { mediaActivityActions, mediaActivityDate, mediaActivityShelfChoices } from './media-activity.js';
import { supabaseRpc } from './supabase.js';
import './media-activity.css';

const historyPageSize = 8;

export default function MediaActivity({ item, accessToken, preview, originShelfId, onShelfChange }) {
  const panelId = useId();
  const actionId = useId();
  const addId = useId();
  const removeId = useId();
  const actions = mediaActivityActions(item.type);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [activity, setActivity] = useState(actions[0][0]);
  const [date, setDate] = useState(sydneyCalendarDay);
  const [removeIdValue, setRemove] = useState('');
  const [addIdValue, setAdd] = useState('');
  const [busy, setBusy] = useState(false);
  const [historyLimit, setHistoryLimit] = useState(historyPageSize);
  const pending = useRef(null);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!open) return;
    let ignore = false;
    supabaseRpc('get_media_activity', { target_media_item_id: item.database_id, device_preview: preview }, { accessToken, fresh: true })
      .then((result) => {
        if (ignore) return;
        setState(result);
        setLoadError(false);
        if (result.events.some((event) => event.activity_type === 'watched' || event.activity_type === 'rewatched')) {
          setActivity('rewatched');
        }
      })
      .catch(() => { if (!ignore) setLoadError(true); });
    return () => { ignore = true; };
  }, [accessToken, item.database_id, loadAttempt, open, preview]);

  const chosenAction = actions.find(([value]) => value === activity);
  const validDate = mediaActivityDate(date);
  const canRemove = activity === 'watched' || activity === 'rewatched';
  const watchlists = (state?.watchlists || []).slice().sort((left, right) =>
    Number(right.id === originShelfId) - Number(left.id === originShelfId));
  const relatedShelves = state?.related_shelves || [];
  const queues = relatedShelves.filter((shelf) => shelf.kind === 'queue' && shelf.contains_item);
  const shelfChoices = mediaActivityShelfChoices(relatedShelves, chosenAction, validDate);
  const removal = canRemove && watchlists.find((shelf) => shelf.id === removeIdValue);
  const addition = shelfChoices.find((shelf) => shelf.id === addIdValue);

  async function save(event) {
    event.preventDefault();
    if (inFlight.current || !state?.recording_active || !validDate) return;
    const payload = {
      target_media_item_id: item.database_id,
      activity_type: activity,
      occurred_on: validDate,
      remove_from_watchlist_id: removal?.id ?? null,
      add_to_shelf_id: addition?.id ?? null,
      device_preview: preview,
    };
    const attempt = JSON.stringify(payload);
    if (pending.current?.attempt !== attempt) pending.current = { attempt, id: crypto.randomUUID() };
    inFlight.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await supabaseRpc('record_media_activity', { ...payload, request_id: pending.current.id }, { accessToken });
      pending.current = null;
      setState(result);
      if (activity === 'watched') setActivity('rewatched');
      setRemove('');
      setAdd('');
      setNotice('Activity saved.');
    } catch {
      setError('Activity could not be saved. Try again.');
      return;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
    if (removal || addition) {
      try {
        await onShelfChange([removal, addition].filter(Boolean));
      } catch {
        setNotice('Activity saved. Reload to refresh the shelves.');
      }
    }
  }

  return <div className="media-activity">
    <button className="drawer-social-trigger" type="button" disabled={busy} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
      <History size={17} aria-hidden="true" />Activity<ChevronDown className="media-activity-chevron" size={15} aria-hidden="true" />
    </button>
    <section id={panelId} className="media-activity-page" aria-label="Media activity" hidden={!open}>
      {loadError ? <div role="status">Activity history could not be loaded. <button type="button" className="date-logged-today" onClick={() => {
        setLoadError(false);
        setLoadAttempt((attempt) => attempt + 1);
      }}>Try again</button></div> : !state ? <p role="status">Loading activity…</p> : <>
        {!state.recording_active && <p className="media-activity-note">
          Recording opens {formatLoggedDate(sydneyCalendarDay(new Date(state.recording_starts_at)))} (Sydney time).
        </p>}
        {queues.length > 0 && <p className="media-activity-note">On {queues.map((shelf) => shelf.name).join(', ')}.</p>}
        <form onSubmit={save}>
          <fieldset disabled={busy}>
            <label htmlFor={actionId}>Activity to record</label>
            <select id={actionId} value={activity} onChange={(event) => {
              setActivity(event.target.value);
              setAdd('');
              setRemove('');
            }}>
              {actions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <LoggedDateField label="Activity date" optional={false} todayValue={sydneyCalendarDay} value={date} onChange={setDate} />
            {date && !validDate && <p className="media-activity-note">Enter a valid date on or before today.</p>}
            {canRemove && watchlists.length > 0 && <>
              <label htmlFor={removeId}>Remove from Watchlist</label>
              <select id={removeId} value={removal?.id || ''} onChange={(event) => setRemove(event.target.value)}>
                <option value="">Keep on Watchlist</option>
                {watchlists.map((shelf) => <option key={shelf.id} value={shelf.id}>{shelf.name}</option>)}
              </select>
            </>}
            {shelfChoices.length > 0 && <>
              <label htmlFor={addId}>Also add to shelf</label>
              <select id={addId} value={addition?.id || ''} onChange={(event) => setAdd(event.target.value)}>
                <option value="">Activity history only</option>
                {shelfChoices.map((shelf) => <option key={shelf.id} value={shelf.id}>{shelf.name}</option>)}
              </select>
            </>}
            <button type="submit" className="date-logged-today media-activity-save" disabled={!state.recording_active || !validDate}>{busy ? 'Saving…' : 'Save activity'}</button>
          </fieldset>
          {error && <p role="alert" className="media-activity-error">{error}</p>}
          <p className="media-activity-notice" role="status">{notice}</p>
        </form>
        <h2>Your activity history</h2>
        {state.events.length === 0 ? <p>Nothing recorded for this title yet.</p> : <>
          <ul>
            {state.events.slice(0, historyLimit).map((event) => {
              const label = actions.find(([value]) => value === event.activity_type)?.[2];
              const recordedDay = sydneyCalendarDay(new Date(event.recorded_at));
              return <li key={event.id}>
                <strong>{label || 'Activity recorded'}</strong>
                {event.occurred_on && <time dateTime={event.occurred_on}>{formatLoggedDate(event.occurred_on)}</time>}
                {recordedDay !== event.occurred_on && <small>Logged <time dateTime={recordedDay}>{formatLoggedDate(recordedDay)}</time></small>}
              </li>;
            })}
          </ul>
          {historyLimit < state.events.length && <button type="button" className="date-logged-today" onClick={() => setHistoryLimit(historyLimit + historyPageSize)}>Show more</button>}
        </>}
      </>}
    </section>
  </div>;
}
