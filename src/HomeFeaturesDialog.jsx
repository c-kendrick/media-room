import { useEffect, useRef, useState } from 'react';
import { RotateCw, X } from 'lucide-react';
import { FEATURES } from './feature-releases.js';
import { refreshShelfMatches } from './use-home-features.js';

export default function HomeFeaturesDialog({ settings, club, accessToken, catalogue, confirming, allowPublishedActivityPreview, onConfirm, onMetadataChange, onOpenDemo, onClose, Button }) {
  const [refreshing, setRefreshing] = useState(false);
  const [status, setStatus] = useState('');
  const refreshVersion = useRef(0);
  const dialog = useRef(null);
  const refreshStart = useRef(null);
  useEffect(() => {
    dialog.current?.querySelector('button')?.focus();
    return () => { refreshVersion.current += 1; };
  }, []);

  const refreshMatches = async () => {
    if (refreshing || !club) return;
    const version = ++refreshVersion.current;
    setRefreshing(true);
    setStatus('Checking the club catalogue…');
    let checked = 0;
    try {
      let more;
      let afterKey = null;
      if (refreshStart.current?.clubId !== club.id) refreshStart.current = null;
      do {
        const batch = await refreshShelfMatches(accessToken, club.id, { startedAt: refreshStart.current?.startedAt, afterKey });
        if (version !== refreshVersion.current) return;
        refreshStart.current = { clubId: club.id, startedAt: batch.startedAt };
        checked += batch.checked || 0;
        const failed = Number(batch.failed || 0);
        setStatus(checked + ' catalogue entries checked.');
        if (batch.interrupted || failed > 0) {
          throw new Error(batch.error || (batch.failureStage === 'tmdb_unavailable'
            ? 'TMDB is temporarily unavailable.'
            : 'Some shelf matches could not be synced.'));
        }
        afterKey = batch.afterKey ?? null;
        more = batch.more;
      } while (more);
      refreshStart.current = null;
      setStatus(checked ? checked + ' catalogue entries checked. Matches are ready.' : 'Shelf matches are up to date.');
    } catch (error) {
      if (version === refreshVersion.current) setStatus(error.message + ' Select Refresh Shelf Matches to resume.');
    } finally {
      if (version === refreshVersion.current) {
        setRefreshing(false);
        if (checked) onMetadataChange();
      }
    }
  };

  const requestRelease = (feature, state) => {
    const action = { published: 'Publish', disabled: 'Disable', permanent: 'Fully Publish' }[state];
    const message = {
      published: 'This feature will be available to all eligible members.',
      disabled: 'Public access will be turned off. Administrator device previews will still be available.',
      permanent: 'This feature will become a permanent part of Media Room and leave the Features menu. This action is permanent.',
    }[state];
    onConfirm({ title: action + ' ' + feature.name + '?', message, confirmLabel: action,
      onConfirm: () => settings.saveRelease(feature.id, state) });
  };
  const available = FEATURES.filter((feature) => !settings.permanent[feature.id] && (onOpenDemo || !feature.webOnly));

  return <div className="modal-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section ref={dialog} className="account-dialog home-features-dialog" role="dialog" aria-modal="true" aria-labelledby="home-features-title" inert={confirming}>
      <button type="button" className="close" onClick={onClose} aria-label="Back to account"><X /></button>
      <div className="account-dialog-body">
        <header className="home-features-heading">
          <div className="home-accent-bar" aria-hidden="true" />
          <h2 id="home-features-title">{catalogue ? 'Shelf Matches' : 'Features'}</h2>
          <p>{catalogue ? 'Refresh Christmas, seasonal and Cinema Spotlight matches for films and series in ' + club.name + '.' : 'Preview on this device or publish for everyone.'}</p>
        </header>
        {catalogue ? <section className="home-settings-section" aria-label="Shelf metadata">
          <div className="home-feature-actions"><Button icon={RotateCw} className="quiet-button" disabled={refreshing}
            onClick={refreshMatches}>{refreshing ? 'Checking…' : 'Refresh Shelf Matches'}</Button></div>
          {status && <small role="status">{status}</small>}
        </section> : <div className="home-feature-list">
          {!available.length && <p>No features to configure here.</p>}
          {available.map((feature) => {
            const live = settings.live[feature.id] === true;
            const preview = settings.preview[feature.id] === true;
            const canPreview = !feature.requires || settings.enabled(feature.requires);
            const canPublish = !feature.requires || settings.live[feature.requires];
            const canMakePermanent = !feature.requires || settings.permanent[feature.requires];
            const canDisable = !FEATURES.some((entry) => entry.requires === feature.id && settings.live[entry.id]);
            return <section key={feature.id} className="home-feature-row" aria-label={feature.name}>
              <span className="home-feature-copy"><b>{feature.name}</b><small>{feature.description}</small></span>
              <b className={live ? 'home-feature-state is-live' : 'home-feature-state'}>{live ? 'Published' : preview && canPreview ? 'Admin Preview' : 'Disabled'}</b>
              <div className="home-feature-actions">
                {(!live || (feature.id === 'media_activity' && allowPublishedActivityPreview)) && <label><input type="checkbox" checked={preview && canPreview} disabled={!canPreview}
                  onChange={(event) => settings.setPreview({ [feature.id]: event.target.checked })}
                  aria-label={'Preview ' + feature.name} />Preview on this device</label>}
                <Button className="quiet-button" disabled={live ? !canDisable : !canPublish} onClick={() => requestRelease(feature, live ? 'disabled' : 'published')}
                  aria-label={(live ? 'Disable ' : 'Publish ') + feature.name}>{live ? 'Disable' : 'Publish'}</Button>
                {live && <Button className="quiet-button" disabled={!canMakePermanent} onClick={() => requestRelease(feature, 'permanent')}>Fully Publish</Button>}
              </div>
              {!canPublish && <small>Publish Account Settings to release this feature.</small>}
              {live && !canMakePermanent && <small>Fully publish Account Settings to make this feature permanent.</small>}
              {live && !canDisable && <small>Disable the published preferences first.</small>}
            </section>;
          })}
          {onOpenDemo && <section className="home-settings-section" aria-labelledby="sample-wrapped-title">
            <h3 id="sample-wrapped-title">Sample Wrapped</h3>
            <p>Explore a fresh fictional year as Admin with a made-up club, people and media.</p>
            <Button className="quiet-button" onClick={onOpenDemo}>Open Sample Wrapped</Button>
          </section>}
        </div>}
      </div>
    </section>
  </div>;
}
