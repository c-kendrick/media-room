import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { supabaseRpc } from './supabase.js';

const defaults = { new_item_placement: 'beginning', prompt_for_logged_date: true };

export function useAccountPreferences(accessToken, available, preview) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const currentToken = useRef(accessToken);
  const saving = useRef(false);
  currentToken.current = accessToken;
  const value = result && result.token === accessToken ? result.value : defaults;
  useEffect(() => {
    if (!available || !accessToken) return;
    let active = true;
    const load = () => {
      if (saving.current || document.hidden) return;
      supabaseRpc('get_media_room_preferences', { device_preview: preview }, { accessToken, fresh: true })
        .then((value) => { if (active && !saving.current) { setResult({ token: accessToken, value }); setError(''); } })
        .catch(() => { if (active && !saving.current) setError('Preferences could not be loaded.'); });
    };
    load();
    document.addEventListener('visibilitychange', load);
    return () => { active = false; document.removeEventListener('visibilitychange', load); };
  }, [accessToken, available, preview, refresh]);

  const save = async (patch) => {
    if (saving.current) throw new Error('A preference is already being saved.');
    saving.current = true;
    setBusy(true);
    setError('');
    setResult({ token: accessToken, value: { ...value, ...patch } });
    try {
      const confirmed = await supabaseRpc('save_media_room_preferences', {
        placement: patch.new_item_placement ?? null, prompt_for_date: patch.prompt_for_logged_date ?? null,
        device_preview: preview,
      }, { accessToken, fresh: true });
      if (currentToken.current === accessToken) setResult({ token: accessToken, value: confirmed });
    } catch (cause) {
      if (currentToken.current === accessToken) {
        setResult({ token: accessToken, value });
        setError('That preference could not be saved. Your previous choice was restored.');
      }
      throw cause;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  return { value, save, busy, error, ready: result?.token === accessToken && Boolean(result), reload: () => setRefresh((n) => n + 1) };
}

export function AccountPreferences({ preferences, features, Button, onClose }) {
  const close = useRef(null);
  useEffect(() => { close.current?.focus(); }, []);
  return <div className="modal-layer" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section className="account-dialog home-features-dialog" role="dialog" aria-modal="true" aria-labelledby="preferences-title">
      <button ref={close} type="button" className="close" onClick={onClose} aria-label="Back to account"><X /></button>
      <div className="account-dialog-body">
        <div className="home-accent-bar" aria-hidden="true" />
        <h2 id="preferences-title">Settings</h2>
        <p>These preferences follow your account across devices.</p>
        {preferences.error && <p className="auth-error" role="alert">{preferences.error}{!preferences.ready && <Button onClick={preferences.reload}>Try again</Button>}</p>}
        {!preferences.ready && !preferences.error && <p role="status">Loading preferences…</p>}
        {preferences.ready && <div className="home-feature-list">
          {features.enabled('new_item_placement') && <fieldset className="home-feature-row preference-options" disabled={preferences.busy}>
            <legend>New item placement</legend>
            {[['beginning', 'Beginning of shelf'], ['end', 'End of shelf']].map(([value, label]) =>
              <Button className="quiet-button" key={value} aria-pressed={preferences.value.new_item_placement === value}
                onClick={() => void preferences.save({ new_item_placement: value }).catch(() => {})}>{label}</Button>)}
          </fieldset>}
          {features.enabled('date_logged_prompt') && <label className="home-feature-row preference-check">
            <b>Prompt for Date Logged</b>
            <input type="checkbox" checked={preferences.value.prompt_for_logged_date} disabled={preferences.busy}
              onChange={(event) => void preferences.save({ prompt_for_logged_date: event.target.checked }).catch(() => {})} />
          </label>}
        </div>}
      </div>
    </section>
  </div>;
}
