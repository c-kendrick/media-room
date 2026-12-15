import { useEffect, useRef, useState } from 'react';
import { RotateCw, X } from 'lucide-react';
import { HOME_FEATURES } from './home-update.js';
import { updateChristmasMetadata } from './use-home-features.js';

const christmasTestDays = [
  ['11-30', '30 Nov'], ['12-01', '1 Dec'], ['12-25', '25 Dec'], ['12-27', '27 Dec'], ['12-28', '28 Dec'],
];

export default function HomeFeaturesDialog({ settings, club, accessToken, confirming, onConfirm, onMetadataChange, onClose, Button }) {
  const [refreshing, setRefreshing] = useState(false);
  const [status, setStatus] = useState('');
  const refreshVersion = useRef(0);
  const dialog = useRef(null);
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
      do {
        const batch = await updateChristmasMetadata(accessToken, club.id);
        if (version !== refreshVersion.current) return;
        checked += batch.checked;
        setStatus(checked + ' catalogue entries checked.');
        if (batch.interrupted) throw new Error('TMDB is temporarily unavailable.');
        more = batch.more;
      } while (more);
      setStatus(checked ? checked + ' catalogue entries checked. Matches are ready.' : 'Christmas matches are up to date.');
    } catch (error) {
      if (version === refreshVersion.current) setStatus(error.message + ' Select Refresh matches to resume.');
    } finally {
      if (version === refreshVersion.current) {
        setRefreshing(false);
        if (checked) onMetadataChange();
      }
    }
  };

  const requestRelease = (feature, goLive) => {
    const action = goLive ? 'Publish' : 'Disable';
    const disablesShelf = !goLive && feature.id === 'home_redesign' && settings.live.christmas_shelf;
    onConfirm({
      title: action + ' ' + feature.name + '?',
      message: goLive
        ? 'This feature will be live for all eligible viewers.'
        : disablesShelf ? 'Home and the Christmas shelf will be disabled for all viewers.'
          : 'This feature will be disabled for all viewers.',
      confirmLabel: action,
      onConfirm: () => settings.saveLive(feature.id, goLive),
    });
  };

  const previewYear = (settings.previewDay || settings.day).slice(0, 4);
  return <div className="modal-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section ref={dialog} className="account-dialog home-features-dialog" role="dialog" aria-modal="true" aria-labelledby="home-features-title" inert={confirming}>
      <button type="button" className="close" onClick={onClose} aria-label="Back to account"><X /></button>
      <div className="account-dialog-body">
        <header className="home-features-heading">
          <div className="home-accent-bar" aria-hidden="true" />
          <h2 id="home-features-title">Features</h2>
          <p>Preview on this device or publish for everyone.</p>
        </header>
        <div className="home-feature-list">
          {HOME_FEATURES.map((feature) => {
            const live = settings.live[feature.id] === true;
            const preview = settings.preview[feature.id] === true;
            const canPreview = !feature.requires || settings.home;
            const canPublish = !feature.requires || settings.live[feature.requires];
            return <section key={feature.id} className="home-feature-row" aria-label={feature.name}>
              <span className="home-feature-copy"><b>{feature.name}</b><small>{feature.description}</small></span>
              <b className={live ? 'home-feature-state is-live' : 'home-feature-state'}>{live ? 'Live' : preview && canPreview ? 'Admin Preview' : 'Disabled'}</b>
              <div className="home-feature-actions">
                <label><input type="checkbox" checked={preview && canPreview} disabled={!canPreview}
                  onChange={(event) => settings.setPreview({ [feature.id]: event.target.checked })}
                  aria-label={'Preview ' + feature.name} />Preview on this device</label>
                <Button className="quiet-button" disabled={!live && !canPublish} onClick={() => requestRelease(feature, !live)}
                  aria-label={(live ? 'Disable ' : 'Publish ') + feature.name}>{live ? 'Disable' : 'Publish'}</Button>
              </div>
              {!canPublish && <small>Publish Home to release the Christmas shelf.</small>}
            </section>;
          })}
        </div>
        <section className="home-settings-section" aria-labelledby="home-preview-date">
          <h3 id="home-preview-date">Preview date</h3>
          <p>Applies to Christmas features selected for preview. Sydney today is {settings.day}.</p>
          <label className="home-feature-date">Simulated date<input type="date" min="1900-01-01" max="9999-12-31"
            value={settings.previewDay || ''} onChange={(event) => settings.setPreview({ date: event.target.value || null })} /></label>
          <div className="home-feature-actions">
            {christmasTestDays.map(([day, label]) => <Button className="quiet-button" key={day}
              aria-pressed={settings.previewDay === previewYear + '-' + day}
              onClick={() => settings.setPreview({ date: previewYear + '-' + day })}>{label}</Button>)}
            <Button className="quiet-button" disabled={!settings.previewDay} onClick={() => settings.setPreview({ date: null })}>Use today's date</Button>
          </div>
        </section>
        {club && <section className="home-settings-section" aria-labelledby="home-catalogue">
          <h3 id="home-catalogue">Christmas matches</h3>
          <p>Check existing films and series in {club.name} against TMDB. You can resume a partial refresh.</p>
          <div className="home-feature-actions"><Button icon={RotateCw} className="quiet-button" disabled={refreshing}
            onClick={refreshMatches}>{refreshing ? 'Checking…' : 'Refresh matches'}</Button></div>
          {status && <small role="status">{status}</small>}
        </section>}
      </div>
    </section>
  </div>;
}
