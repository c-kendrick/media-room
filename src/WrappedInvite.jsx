import { ArrowUpRight, Clapperboard } from 'lucide-react';
import './wrapped-invite.css';

export function WrappedInvite({ onOpen }) {
  return <button type="button" className="wrapped-invite" data-wrapped-invite onClick={onOpen}>
    <span className="wrapped-invite-mark" aria-hidden="true"><Clapperboard /></span>
    <span><small>The founding year</small><strong>Wrapped ’26</strong></span>
    <span className="wrapped-invite-action">Explore Wrapped <ArrowUpRight size={16} /></span>
  </button>;
}
