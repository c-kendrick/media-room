import { useLayoutEffect, useRef, useState } from 'react';
import { Eye } from 'lucide-react';
import { LightweightMarkdown } from './LightweightMarkdown.jsx';

export function supportsMediaNotes(item) {
  return Boolean(item.database_id && !item.deleted_at && ['film', 'television', 'book', 'game'].includes(item.type));
}

function RevealSpoiler({ onReveal }) {
  return <button type="button" className="drawer-social-trigger note-reveal" onClick={onReveal}>
    <Eye size={16} aria-hidden="true" />Reveal spoiler
  </button>;
}

function ProtectedNote({ children }) {
  const [revealed, setRevealed] = useState(false);
  const content = useRef(null);
  useLayoutEffect(() => {
    if (!revealed) return;
    (content.current?.querySelector('textarea') || content.current)?.focus();
  }, [revealed]);
  return revealed
    ? <div ref={content} tabIndex={-1}>{children}</div>
    : <RevealSpoiler onReveal={() => setRevealed(true)} />;
}

export function MediaNote({ text, spoiler, className }) {
  if (!text?.trim()) return null;
  const note = <LightweightMarkdown className={className}>{text}</LightweightMarkdown>;
  return spoiler ? <ProtectedNote key={text}>{note}</ProtectedNote> : note;
}

export function MediaNoteFields({ form, setForm, protect, allowSpoilers, rows, disabled }) {
  const fields = <>
    <label className="full">Notes
      <textarea rows={rows} placeholder={allowSpoilers ? 'Notes, thoughts & reviews' : undefined}
        value={form.notes} disabled={disabled}
        onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))} />
    </label>
    {allowSpoilers && <label className="full note-spoiler-option">
      <input type="checkbox" checked={form.notes_spoiler} disabled={disabled}
        onChange={(event) => setForm((current) => ({ ...current, notes_spoiler: event.target.checked }))} />
      This note contains spoilers
    </label>}
  </>;
  return protect ? <div className="full"><ProtectedNote>{fields}</ProtectedNote></div> : fields;
}
