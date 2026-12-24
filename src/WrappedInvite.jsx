import './wrapped-invite.css';

export function WrappedInvite({ onOpen, compact = false }) {
  return <button type="button" className={compact ? 'wrapped-invite wrapped-invite-compact' : 'wrapped-invite'} data-wrapped-invite onClick={onOpen}>
    <strong>Wrapped 2026</strong>
  </button>;
}
