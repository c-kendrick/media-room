import { Archive } from 'lucide-react';
import './wrapped-invite.css';

export function WrappedInvite({ onOpen, compact = false }) {
  return <button type="button" className={compact ? 'wrapped-invite wrapped-invite-compact' : 'wrapped-invite'} data-wrapped-invite onClick={onOpen}>
    <strong>Wrapped 2026</strong>
  </button>;
}

export function WrappedArchiveInvite({ onOpen }) {
  return <button type="button" className="wrapped-archive-invite" data-wrapped-archive onClick={onOpen}>
    <Archive size={16} aria-hidden="true" /> Wrapped Archive
  </button>;
}
