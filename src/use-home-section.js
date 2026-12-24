import { useEffect, useMemo, useRef, useState } from 'react';
import { ScopedRequestRegistry } from './library-loading.js';
import { supabaseRpc } from './supabase.js';

const requests = new ScopedRequestRegistry({ timeoutMs: 8_000 });
const RECHECK_AFTER = 60_000;
const EMPTY = Object.freeze([]);

export function readHomeSection(rpc, args, token, load = (signal) =>
  supabaseRpc(rpc, args, { accessToken: token, fresh: true, signal })) {
  return requests.run(JSON.stringify([rpc, token, args]), ({ signal }) => load(signal));
}

export function homeAccessDenied(error) {
  return error?.status === 401 || error?.status === 403 || error?.code === '42501';
}

// Owned by App so switching to a library or searching Home keeps settled data.
export function useHomeSection(rpc, { clubId, token, enabled, active, preview, identityPreview, members, revision, scopeKey, load }) {
  const scope = useMemo(() => ({ clubId, token, enabled, preview, identityPreview, members, scopeKey }), [clubId, token, enabled, preview, identityPreview, members, scopeKey]);
  const [result, setResult] = useState(null);
  const [retry, setRetry] = useState(0);
  const updateVersion = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const current = result?.scope === scope ? result : null;

  useEffect(() => {
    if (!enabled || !active || !clubId || !token) return;
    let subscribed = true;
    let pending = false;
    const refresh = async () => {
      if (pending || document.hidden) return;
      pending = true;
      const version = updateVersion.current;
      try {
        const requestArgs = scopeKey !== undefined
          ? scopeKey
          : {
            target_club_id: clubId,
            ...(preview === undefined ? {} : { device_preview: preview }),
            ...(identityPreview ? { identity_preview: true } : {}),
          };
        const rows = await readHomeSection(
          rpc,
          requestArgs,
          token,
          loadRef.current ? (signal) => loadRef.current(signal) : undefined,
        );
        if (subscribed && updateVersion.current === version) {
          setResult({ scope, rows: Array.isArray(rows) ? rows : EMPTY, status: 'ready', revision, retry, checkedAt: Date.now() });
        }
      } catch (error) {
        if (subscribed) setResult((previous) => ({
          scope, rows: previous?.scope === scope && !homeAccessDenied(error) ? previous.rows : null,
          status: 'error', revision, retry, checkedAt: Date.now(),
        }));
      } finally {
        pending = false;
      }
    };
    if (!current || current.revision !== revision || current.retry !== retry || Date.now() - current.checkedAt >= RECHECK_AFTER) {
      void refresh();
    }
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    return () => {
      subscribed = false;
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [rpc, scope, active, revision, retry]);

  const update = (change) => {
    updateVersion.current += 1;
    setResult((previous) => previous?.scope === scope && previous.rows
      ? { ...previous, rows: change(previous.rows), checkedAt: Date.now() } : previous);
  };
  return {
    rows: current?.rows ?? null,
    status: current?.status ?? (enabled && clubId && token ? 'pending' : 'idle'),
    reload: () => setRetry((attempt) => attempt + 1),
    update,
  };
}
