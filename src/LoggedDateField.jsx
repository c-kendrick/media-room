import { useEffect, useId, useRef, useState } from 'react';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { formatLoggedDate, normalizeLoggedDate, parseLoggedDateInput, todayLoggedDate } from './logged-date.js';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const ARROW_DAYS = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
const MONTH_LABEL = new Intl.DateTimeFormat('en-AU', { month: 'long', timeZone: 'UTC' });
const MONTH_NAMES = Array.from({ length: 12 }, (_, month) => MONTH_LABEL.format(new Date(Date.UTC(2000, month, 1))));
const PERIOD_LABEL = { days: 'month', months: 'year', years: 'decade' };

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

export function LoggedDateField({ value, onChange, label = 'Date logged', optional = true, showOptional = optional, todayValue = todayLoggedDate }) {
  const inputId = useId();
  const calendarId = useId();
  const yearInputId = useId();
  const toggle = useRef(null);
  const focusedOption = useRef(null);
  const focusAfterRender = useRef(false);
  const [text, setText] = useState(() => dateInputValue(value));
  const [cursor, setCursor] = useState('');
  const [view, setView] = useState('days');
  const [decade, setDecade] = useState(0);
  const [yearInput, setYearInput] = useState('');
  const selected = normalizeLoggedDate(value);
  const today = todayValue();
  const month = cursor.slice(0, 7);
  const shownMonth = Number(cursor.slice(5, 7));
  const shownYear = Number(cursor.slice(0, 4));
  const firstYear = Math.max(1, decade);
  const lastYear = decade + 9;
  const canJumpToYear = /^\d{1,4}$/.test(yearInput) && Number(yearInput) >= 1;

  useEffect(() => {
    if (!focusAfterRender.current) return;
    focusedOption.current?.focus();
    focusAfterRender.current = false;
  }, [cursor, view]);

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
    focusAfterRender.current = true;
    setView('days');
    setCursor(selected || today);
  }

  function showYears() {
    focusAfterRender.current = true;
    setDecade(Math.floor(shownYear / 10) * 10);
    setYearInput('');
    setView('years');
  }

  function chooseYear(year) {
    focusAfterRender.current = true;
    setCursor(shiftMonth(cursor, (year - shownYear) * 12));
    setView('months');
  }

  function chooseMonth(monthNumber) {
    focusAfterRender.current = true;
    setCursor(shiftMonth(cursor, monthNumber - shownMonth));
    setView('days');
  }

  function movePeriod(direction) {
    if (view === 'years') setDecade((current) => current + 10 * direction);
    else setCursor(shiftMonth(cursor, direction * (view === 'months' ? 12 : 1)));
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
    focusAfterRender.current = true;
    setCursor(next);
  }

  const monthStart = cursor ? asDate(`${month}-01`) : null;
  const monthEnd = monthStart ? new Date(monthStart) : null;
  if (monthEnd) monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
  const firstPeriod = view === 'years' ? decade === 0 : view === 'months' ? shownYear === 1 : month === '0001-01';
  const lastPeriod = view === 'years' ? decade === 9990 : view === 'months' ? shownYear === 9999 : month === '9999-12';

  return (
    <div className="date-logged-field">
      <label className="date-logged-label" htmlFor={inputId}>{label} {showOptional && <span className="field-hint">Optional</span>}</label>
      <div className="date-logged-controls">
        <div className="date-logged-entry">
          <input id={inputId} value={text} required={!optional} placeholder="DD/MM/YYYY" autoComplete="off" spellCheck={false} onChange={(event) => {
            const next = event.target.value;
            setText(next);
            const date = parseLoggedDateInput(next);
            onChange(date || next.trim());
            if (cursor && date) setCursor(date);
          }} />
          {text && <button type="button" className="date-logged-icon" aria-label="Clear date" title="Clear date" onClick={() => chooseDate('', true)}><X size={14} /></button>}
          <button ref={toggle} type="button" className="date-logged-icon" aria-label="Calendar" aria-expanded={Boolean(cursor)} aria-controls={calendarId} onClick={toggleCalendar}><CalendarDays size={17} /></button>
        </div>
        <button type="button" className="date-logged-today" onClick={() => chooseDate(todayValue())}>Today</button>
      </div>
      {monthStart && <div id={calendarId} className="logged-date-calendar" role="group" aria-label={`Choose ${label.toLowerCase()}`}>
        <div className="logged-date-calendar-header">
          <button type="button" className="date-logged-icon" aria-label={`Previous ${PERIOD_LABEL[view]}`} disabled={firstPeriod} onClick={() => movePeriod(-1)}><ChevronLeft size={17} /></button>
          <div className="logged-date-calendar-period" aria-live="polite">
            {view === 'days' && <button type="button" aria-label={`Choose month, ${MONTH_NAMES[shownMonth - 1]}`} onClick={() => { focusAfterRender.current = true; setView('months'); }}>
              {MONTH_NAMES[shownMonth - 1]} <ChevronDown size={12} />
            </button>}
            {view === 'years' ? <strong>{firstYear}–{lastYear}</strong> : (
              <button type="button" aria-label={`Choose year, ${shownYear}`} onClick={showYears}>{shownYear} <ChevronDown size={12} /></button>
            )}
          </div>
          <button type="button" className="date-logged-icon" aria-label={`Next ${PERIOD_LABEL[view]}`} disabled={lastPeriod} onClick={() => movePeriod(1)}><ChevronRight size={17} /></button>
        </div>
        {view === 'years' && <>
          <div className="logged-date-calendar-years" role="group" aria-label="Choose a year">
            {Array.from({ length: lastYear - firstYear + 1 }, (_, index) => {
              const year = firstYear + index;
              return <button key={year} type="button" ref={year === shownYear ? focusedOption : null} aria-pressed={year === shownYear} onClick={() => chooseYear(year)}>{year}</button>;
            })}
          </div>
          <div className="logged-date-year-entry">
            <label htmlFor={yearInputId}>Jump to year</label>
            <input id={yearInputId} value={yearInput} inputMode="numeric" maxLength={4} placeholder="YYYY" onChange={(event) => setYearInput(event.target.value)} onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              if (canJumpToYear) chooseYear(Number(yearInput));
            }} />
            <button type="button" className="date-logged-today" disabled={!canJumpToYear} onClick={() => chooseYear(Number(yearInput))}>Go</button>
          </div>
        </>}
        {view === 'months' && <div className="logged-date-calendar-months" role="group" aria-label="Choose a month">
          {MONTH_NAMES.map((name, index) => (
            <button key={name} type="button" ref={shownMonth === index + 1 ? focusedOption : null} aria-pressed={shownMonth === index + 1} onClick={() => chooseMonth(index + 1)}>{name}</button>
          ))}
        </div>}
        {view === 'days' && <div className="logged-date-calendar-days">
          {WEEKDAYS.map((day) => <span key={day} className="logged-date-weekday" aria-hidden="true">{day}</span>)}
          {Array.from({ length: monthEnd.getUTCDate() }, (_, index) => {
            const day = index + 1;
            const date = `${month}-${String(day).padStart(2, '0')}`;
            return <button key={date} type="button" ref={date === cursor ? focusedOption : null} tabIndex={date === cursor ? 0 : -1}
              style={day === 1 ? { gridColumnStart: weekdayIndex(monthStart) + 1 } : undefined}
              aria-label={formatLoggedDate(date)} aria-current={date === today ? 'date' : undefined} aria-pressed={date === selected}
              onKeyDown={navigateDays} onClick={() => chooseDate(date, true)}>{day}</button>;
          })}
        </div>}
      </div>}
    </div>
  );
}
