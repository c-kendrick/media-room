import { useEffect, useId, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { formatLoggedDate, normalizeLoggedDate, parseLoggedDateInput, todayLoggedDate } from './logged-date.js';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const ARROW_DAYS = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
const MONTH_LABEL = new Intl.DateTimeFormat('en-AU', { month: 'long', year: 'numeric', timeZone: 'UTC' });

const asDate = (value) => new Date(`${value}T00:00:00Z`);
const weekdayIndex = (date) => (date.getUTCDay() + 6) % 7;

function dateInputValue(value) {
  return normalizeLoggedDate(value) ? value.split('-').reverse().join('/') : value;
}

function shiftDay(value, days) {
  const date = asDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return normalizeLoggedDate(date.toISOString().split('T')[0]) || value;
}

function shiftMonth(value, months) {
  const date = asDate(value);
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + months + 1, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()));
  return normalizeLoggedDate(date.toISOString().split('T')[0]) || value;
}

export function LoggedDateField({ value, onChange }) {
  const inputId = useId();
  const calendarId = useId();
  const toggle = useRef(null);
  const focusedDay = useRef(null);
  const focusDayAfterRender = useRef(false);
  const [text, setText] = useState(() => dateInputValue(value));
  const [cursor, setCursor] = useState('');
  const selected = normalizeLoggedDate(value);
  const today = todayLoggedDate();
  const month = cursor.slice(0, 7);

  useEffect(() => {
    if (!focusDayAfterRender.current) return;
    focusedDay.current?.focus();
    focusDayAfterRender.current = false;
  }, [cursor]);

  function chooseDate(date, returnFocus = false) {
    setText(dateInputValue(date));
    onChange(date);
    setCursor('');
    if (returnFocus) toggle.current?.focus();
  }

  function toggleCalendar() {
    if (cursor) {
      setCursor('');
      return;
    }
    focusDayAfterRender.current = true;
    setCursor(selected || todayLoggedDate());
  }

  function navigateDays(event) {
    const { key, shiftKey } = event;
    const weekday = weekdayIndex(asDate(cursor));
    let next;
    if (key in ARROW_DAYS) next = shiftDay(cursor, ARROW_DAYS[key]);
    else if (key === 'Home') next = shiftDay(cursor, -weekday);
    else if (key === 'End') next = shiftDay(cursor, 6 - weekday);
    else if (key === 'PageUp') next = shiftMonth(cursor, shiftKey ? -12 : -1);
    else if (key === 'PageDown') next = shiftMonth(cursor, shiftKey ? 12 : 1);
    else return;
    event.preventDefault();
    if (next === cursor) return;
    focusDayAfterRender.current = true;
    setCursor(next);
  }

  const monthStart = cursor ? asDate(`${month}-01`) : null;
  const monthEnd = monthStart ? new Date(monthStart) : null;
  if (monthEnd) monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);

  return (
    <div className="date-logged-field">
      <label className="date-logged-label" htmlFor={inputId}>Date logged <span className="field-hint">Optional</span></label>
      <div className="date-logged-controls">
        <div className="date-logged-entry">
          <input id={inputId} value={text} placeholder="DD/MM/YYYY" autoComplete="off" spellCheck={false} onChange={(event) => {
            const next = event.target.value;
            setText(next);
            const date = parseLoggedDateInput(next);
            onChange(date || next.trim());
            if (cursor && date) setCursor(date);
          }} />
          {text && <button type="button" className="date-logged-icon" aria-label="Clear date" title="Clear date" onClick={() => chooseDate('', true)}><X size={14} /></button>}
          <button ref={toggle} type="button" className="date-logged-icon" aria-label="Calendar" aria-expanded={Boolean(cursor)} aria-controls={calendarId} onClick={toggleCalendar}><CalendarDays size={17} /></button>
        </div>
        <button type="button" className="date-logged-today" onClick={() => chooseDate(todayLoggedDate())}>Today</button>
      </div>
      {monthStart && <div id={calendarId} className="logged-date-calendar" role="group" aria-label="Choose date logged">
        <div className="logged-date-calendar-header">
          <button type="button" className="date-logged-icon" aria-label="Previous month" disabled={month === '0001-01'} onClick={() => setCursor(shiftMonth(cursor, -1))}><ChevronLeft size={17} /></button>
          <strong aria-live="polite">{MONTH_LABEL.format(monthStart)}</strong>
          <button type="button" className="date-logged-icon" aria-label="Next month" disabled={month === '9999-12'} onClick={() => setCursor(shiftMonth(cursor, 1))}><ChevronRight size={17} /></button>
        </div>
        <div className="logged-date-calendar-days">
          {WEEKDAYS.map((day) => <span key={day} className="logged-date-weekday" aria-hidden="true">{day}</span>)}
          {Array.from({ length: monthEnd.getUTCDate() }, (_, index) => {
            const day = index + 1;
            const date = `${month}-${String(day).padStart(2, '0')}`;
            return <button key={date} type="button" ref={date === cursor ? focusedDay : null} tabIndex={date === cursor ? 0 : -1}
              style={day === 1 ? { gridColumnStart: weekdayIndex(monthStart) + 1 } : undefined}
              aria-label={formatLoggedDate(date)} aria-current={date === today ? 'date' : undefined} aria-pressed={date === selected}
              onKeyDown={navigateDays} onClick={() => chooseDate(date, true)}>{day}</button>;
          })}
        </div>
      </div>}
    </div>
  );
}
