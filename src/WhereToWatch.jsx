import { useEffect, useState } from 'react';
import { loadWatchProviders, WATCH_PROVIDER_CATEGORIES, watchProviderLookup } from './watch-providers.js';

export function WhereToWatch({ item, title, detailsPending }) {
  const lookup = watchProviderLookup(item, title, detailsPending);
  const key = lookup ? JSON.stringify(lookup) : null;
  const [result, setResult] = useState(null);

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
  const groups = WATCH_PROVIDER_CATEGORIES.filter(([category]) => current?.data?.providers?.[category]?.length);
  const loading = key ? !current : detailsPending;

  return (
    <section className="drawer-watch-providers" aria-labelledby="drawer-watch-providers-title">
      <header>
        <h2 id="drawer-watch-providers-title">Where to Watch</h2>
        <span>Australia</span>
      </header>
      {groups.length ? (
        <>
          <dl className="watch-provider-groups">
            {groups.map(([category, label]) => (
              <div key={category}>
                <dt>{label}</dt>
                <dd>
                  <ul>
                    {current.data.providers[category].map((provider) => (
                      <li key={provider.id}>
                        {provider.logoPath && <img src={`https://image.tmdb.org/t/p/w92${provider.logoPath}`} alt="" width="23" height="23" loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />}
                        <span>{provider.name}</span>
                      </li>
                    ))}
                  </ul>
                </dd>
              </div>
            ))}
          </dl>
          <p className="watch-provider-credit">Availability by <a href="https://www.justwatch.com/au" target="_blank" rel="noreferrer">JustWatch</a>
            {current.data.link && <> · <a href={current.data.link} target="_blank" rel="noreferrer">View on TMDB</a></>}
          </p>
        </>
      ) : (
        <p className="watch-provider-status" role="status">
          {loading ? 'Checking availability…' : current?.failed ? 'Availability is temporarily unavailable.' : 'No Australian listings found.'}
        </p>
      )}
    </section>
  );
}
