import './wrapped-invite.css';

export function WrappedInvite({ onOpen }) {
  return <button type="button" className="wrapped-invite" data-wrapped-invite onClick={onOpen}>
    <strong>Wrapped 2026</strong>
  </button>;
}
