import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { LoggedDateField } from './LoggedDateField.jsx';
import { normalizeLoggedDate, todayLoggedDate } from './logged-date.js';

export default function LoggedDatePrompt({ item, shelf, Button, onAnswer }) {
  const [value, setValue] = useState(item.logged_on || '');
  const [version, setVersion] = useState(0);
  const [hide, setHide] = useState(false);
  const root = useRef(null);
  useEffect(() => {
    const previous = document.activeElement;
    root.current?.querySelector('input')?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  const date = normalizeLoggedDate(value);
  return createPortal(<div className="modal-layer logged-date-prompt" onMouseDown={(event) => event.target === event.currentTarget && onAnswer(null)}>
    <section ref={root} className="account-dialog" role="dialog" aria-modal="true" aria-labelledby="date-prompt-title">
      <button type="button" className="close" aria-label="Cancel shelf change" onClick={() => onAnswer(null)}><X /></button>
      <div className="account-dialog-body">
        <div className="home-accent-bar" aria-hidden="true" />
        <h2 id="date-prompt-title">Date Logged</h2>
        <p>Add or confirm the date for <b>{item.title}</b> on {shelf.name}.</p>
        <form onSubmit={(event) => { event.preventDefault(); if (date) onAnswer({ date, hide }); }}>
          <LoggedDateField key={version} value={value} onChange={setValue} />
          <Button className="quiet-button" type="button" onClick={() => { setValue(todayLoggedDate()); setVersion((n) => n + 1); }}>Today</Button>
          <label className="preference-check"><input type="checkbox" checked={hide} onChange={(event) => setHide(event.target.checked)} />Do not show again</label>
          <div className="account-actions">
            <Button type="submit" disabled={!date}>Confirm</Button>
            <Button type="button" className="quiet-button" onClick={() => onAnswer({ date: null, hide })}>Skip</Button>
          </div>
        </form>
      </div>
    </section>
  </div>, document.body);
}
