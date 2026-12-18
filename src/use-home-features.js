import { useEffect, useMemo, useRef, useState } from 'react';
import { CHRISTMAS, eventInSeason, nextSydneyMidnight, sydneyCalendarDay } from './home-update.js';
import { scheduledHomeShelves } from './home-shelf-calendar.js';
import { matchHomeShelves } from './home-shelf-matching.js';
import { FEATURES } from './feature-releases.js';
import { supabaseRequest, supabaseRpc } from './supabase.js';

const EMPTY = Object.freeze({});
const NO_ITEMS = Object.freeze([]);

function previewStorageKey(account) {
  if (!account?.profile || account.profile.role !== 'admin') return null;
  try {
    const jwt = account.session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const id = JSON.parse(atob(jwt)).session_id;
    return id ? ['media-room:feature-preview', account.profile.id, id].join(':') : null;
  } catch { return null; }
}

function storedPreview(key) {
  try { return key ? JSON.parse(sessionStorage.getItem(key)) || EMPTY : EMPTY; }
  catch { return EMPTY; }
}

export function useHomeFeatures(account, available) {
  const token = account?.session?.access_token;
  const [config, setConfig] = useState(null);
  const storageKey = useMemo(() => previewStorageKey(account), [token, account?.profile?.id, account?.profile?.role]);
  const previewScope = storageKey || token || null;
  const [local, setLocal] = useState(() => ({ key: previewScope, value: storedPreview(storageKey) }));
  const [day, setDay] = useState(sydneyCalendarDay);
  const requestVersion = useRef(0);
  const currentToken = useRef(token);
  currentToken.current = token;

  useEffect(() => {
    let timer;
    const schedule = () => {
      clearTimeout(timer);
      const now = new Date();
      setDay(sydneyCalendarDay(now));
      timer = setTimeout(schedule, Math.max(1, nextSydneyMidnight(now) - now));
    };
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', schedule); };
  }, []);

  useEffect(() => {
    if (!available) { setConfig(null); return; }
    let active = true;
    const refresh = async () => {
      const request = ++requestVersion.current;
      try {
        const value = await supabaseRpc('get_home_features', {}, { accessToken: token, fresh: true });
        if (active && request === requestVersion.current) {
          setConfig((previous) => previous?.token === token
            && previous?.value?.admin === value?.admin
            && JSON.stringify(previous?.value) === JSON.stringify(value)
            ? previous : { token, value });
        }
      } catch {
        if (active && request === requestVersion.current) setConfig(null);
      }
    };
    const onVisible = () => {
      if (document.hidden) return;
      void refresh();
    };
    void refresh();
    const timer = setInterval(onVisible, 60_000);
    document.addEventListener('visibilitychange', onVisible);
    return () => { active = false; clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [token, available]);

  const current = available && config?.token === token ? config?.value : null;
  const live = current?.live || EMPTY;
  const admin = Boolean(token && current?.admin === true && account?.profile?.role === 'admin'
    && account.profile.approved_at && !account.profile.deactivated_at);
  const preview = admin ? (local.key === previewScope ? local.value : storedPreview(storageKey)) : EMPTY;
  const permanent = current?.permanent || EMPTY;
  const enabled = (id) => {
    const feature = FEATURES.find((entry) => entry.id === id);
    return Boolean((live[id] || preview[id]) && (!feature?.requires || enabled(feature.requires)));
  };
  const season = eventInSeason(CHRISTMAS, day);

  const setPreview = (patch) => {
    if (!admin) return;
    const value = { ...preview, ...patch };
    setLocal({ key: previewScope, value });
    try { if (storageKey) sessionStorage.setItem(storageKey, JSON.stringify(value)); } catch { /* In-memory preview still works. */ }
  };

  const clearPreview = () => {
    setLocal({ key: null, value: EMPTY });
    try { if (storageKey) sessionStorage.removeItem(storageKey); } catch { /* No stored preview to remove. */ }
  };

  const saveRelease = async (id, state) => {
    requestVersion.current += 1;
    const next = await supabaseRpc('set_feature_release', { feature_id: id, release_state: state }, { accessToken: token, fresh: true });
    if (currentToken.current === token) {
      requestVersion.current += 1;
      setConfig({ token, value: next });
    }
  };

  return {
    admin, day, live, permanent, preview, enabled, setPreview, clearPreview, saveRelease,
    theme: season, shelf: season,
  };
}

export function useChristmasItems({ clubId, token, enabled, revision }) {
  const [result, setResult] = useState(null);
  const key = useMemo(() => ({ clubId, token, enabled }), [clubId, token, enabled]);
  useEffect(() => {
    if (!enabled || !clubId || !token) return;
    let active = true;
    supabaseRpc('get_christmas_shelf', {
      target_club_id: clubId,
    }, { accessToken: token, fresh: true }).then((items) => {
      if (active) setResult({ key, items: Array.isArray(items) ? items : NO_ITEMS });
    }).catch(() => { if (active) setResult(null); });
    return () => { active = false; };
  }, [key, clubId, token, enabled, revision]);
  return result?.key === key ? result.items : NO_ITEMS;
}

export function useFeaturedShelves({ clubId, token, enabled, preview, day, revision }) {
  const [result, setResult] = useState(null);
  const scope = useMemo(() => ({ clubId, token, enabled, preview }), [clubId, token, enabled, preview]);
  useEffect(() => {
    if (!enabled || !clubId || !token) return;
    let active = true;
    let request = 0;
    const refresh = async () => {
      if (document.hidden) return;
      const latest = ++request;
      try {
        const rows = await supabaseRpc('get_home_shelf_catalogue', {
          target_club_id: clubId, device_preview: preview,
        }, { accessToken: token, fresh: true });
        if (active && latest === request) setResult({ scope, rows: Array.isArray(rows) ? rows : [] });
      } catch {
        if (active && latest === request) setResult(null);
      }
    };
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [scope, clubId, token, enabled, preview, day, revision]);

  return useMemo(() => {
    if (result?.scope !== scope) return null;
    const scheduled = scheduledHomeShelves(day);
    if (eventInSeason(CHRISTMAS, day)) scheduled.unshift(CHRISTMAS);
    return matchHomeShelves(scheduled, result.rows);
  }, [result, scope, day]);
}

function useFeatureAvailability(rpc, { token, enabled, preview, clubId }, nextCheck) {
  const [result, setResult] = useState(null);
  const scope = useMemo(() => ({ token, preview, clubId, enabled }), [token, preview, clubId, enabled]);

  useEffect(() => {
    if (!enabled || !token) return;
    let active = true;
    let pending = false;
    let timer;
    const refresh = async () => {
      clearTimeout(timer);
      if (pending || document.hidden) return;
      pending = true;
      let value = null;
      try {
        value = await supabaseRpc(rpc, {
          device_preview: preview,
          ...(clubId ? { target_club_id: clubId } : {}),
        }, { accessToken: token, fresh: true });
      } catch { /* A feature without confirmed availability stays hidden. */ }
      finally { pending = false; }
      if (!active) return;
      setResult({ scope, value });
      const delay = nextCheck(value);
      if (delay != null) timer = setTimeout(refresh, delay);
    };
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [rpc, scope, token, enabled, preview, clubId, nextCheck]);

  return result?.scope === scope ? result.value : null;
}

const nextArchiveCheck = () => 60_000;

export function useWrappedArchiveAvailability(options) {
  return useFeatureAvailability('has_accessible_wrapped_archive', options, nextArchiveCheck) === true;
}

const retryActivityAvailability = (value) => value?.recording_active === true ? null : 60_000;

export function useMediaActivityAvailability(options) {
  return useFeatureAvailability('get_media_activity_availability', options, retryActivityAvailability);
}

export function refreshShelfMatches(token, clubId, position) {
  return supabaseRequest('/functions/v1/refresh-shelf-matches', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: { clubId, ...position },
  });
}
