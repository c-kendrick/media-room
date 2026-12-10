import { useEffect, useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { loadWatchProviders, WATCH_PROVIDER_CATEGORIES, watchProviderLookup } from './watch-providers.js';

function ProviderList({ providers }) {
  return <ul className="watch-provider-list">
    {providers.map((provider) => (
      <li key={provider.id}>
        {provider.logoPath && <img src={`https://image.tmdb.org/t/p/w92${provider.logoPath}`} alt="" width="25" height="25" loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />}
        <span>{provider.name}</span>
      </li>
    ))}
  </ul>;
}

export function WhereToWatch({ item, title, detailsPending }) {
  const optionsId = useId();
  const lookup = watchProviderLookup(item, title, detailsPending);
  const key = lookup ? JSON.stringify(lookup) : null;
  const [result, setResult] = useState(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!key) return;
    let active = true;
    loadWatchProviders(key).then((data) => {
      if (active) setResult({ key, data });
    }).catch(() => {
      if (active) setResult({ key, failed: true });
    });
    return () => { active = false; };
  }, [key]);

  const current = key && result?.key === key ? result : null;
  const providers = current?.data?.providers;
  const subscriptions = providers?.flatrate || [];
  const otherGroups = WATCH_PROVIDER_CATEGORIES.filter(([category]) => category !== 'flatrate' && providers?.[category]?.length);
  const hasListings = Boolean(subscriptions.length || otherGroups.length);
  const loading = key ? !current : detailsPending;
  const status = loading ? 'Checking availability…' : current?.failed ? 'Availability is temporarily unavailable.'
    : otherGroups.length ? 'No subscription listings.' : 'No listings found.';

  return (
    <section className="drawer-watch-providers" aria-labelledby="drawer-watch-providers-title">
      <h2 id="drawer-watch-providers-title">
        <button type="button" aria-expanded={expanded && hasListings} aria-controls={optionsId} disabled={!hasListings} onClick={() => setExpanded((open) => !open)}>
          Where to Watch <ChevronDown size={16} aria-hidden="true" />
        </button>
      </h2>
      {subscriptions.length ? <ProviderList providers={subscriptions} /> : <p className="watch-provider-status" role="status">{status}</p>}
      <div id={optionsId} hidden={!expanded || !hasListings}>
        {expanded && (otherGroups.length ? <dl className="watch-provider-groups">
          {otherGroups.map(([category, label]) => (
            <div key={category}>
              <dt>{label}</dt>
              <dd><ProviderList providers={providers[category]} /></dd>
            </div>
          ))}
        </dl> : <p className="watch-provider-status">No other listings found.</p>)}
      </div>
    </section>
  );
}
