import { useEffect, useMemo, useRef, useState } from 'react';
import { CHRISTMAS, eventInSeason, nextSydneyMidnight, sydneyCalendarDay, validCalendarDay } from './home-update.js';
import { supabaseRequest, supabaseRpc } from './supabase.js';

const EMPTY = Object.freeze({});
const NO_ITEMS = Object.freeze([]);
const DEVICE_DECORATIONS = 'media-room:seasonal-decorations';

function readDecorations() {
  try { return localStorage.getItem(DEVICE_DECORATIONS) !== 'off'; }
  catch { return true; }
}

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
  const [decorations, setDecorations] = useState(readDecorations);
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
            && JSON.stringify(previous?.value?.live) === JSON.stringify(value?.live)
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
  const previewDay = validCalendarDay(preview.date) ? preview.date : null;
  const enabled = (id) => live[id] === true || preview[id] === true;
  const home = enabled('home_redesign');
  const christmasPreview = preview.christmas_shelf === true;
  const shelfDate = christmasPreview ? previewDay || day : day;
  const shelf = home && enabled('christmas_shelf') && eventInSeason(CHRISTMAS, shelfDate);
  const theme = enabled('christmas_theme') && eventInSeason(CHRISTMAS, preview.christmas_theme ? previewDay || day : day);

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

  const saveLive = async (id, value) => {
    requestVersion.current += 1;
    const next = await supabaseRpc('set_home_feature', { feature_id: id, go_live: value }, { accessToken: token, fresh: true });
    if (currentToken.current === token) {
      requestVersion.current += 1;
      setConfig({ token, value: next });
    }
  };

  const changeDecorations = (value) => {
    setDecorations(value);
    try { localStorage.setItem(DEVICE_DECORATIONS, value ? 'on' : 'off'); } catch { /* Device setting remains available until reload. */ }
  };

  return {
    admin, day, live, preview, previewDay, setPreview, clearPreview, saveLive,
    decorations, changeDecorations, home, theme, shelf, christmasPreview,
    showPreference: enabled('christmas_theme') || enabled('christmas_shelf'),
  };
}

export function useChristmasItems({ clubId, token, enabled, preview, previewDay, revision }) {
  const [result, setResult] = useState(null);
  const key = useMemo(() => ({ clubId, token, enabled, preview, previewDay }), [clubId, token, enabled, preview, previewDay]);
  useEffect(() => {
    if (!enabled || !clubId || !token) return;
    let active = true;
    supabaseRpc('get_christmas_shelf', {
      target_club_id: clubId, admin_preview: preview, simulated_day: preview ? previewDay : null,
    }, { accessToken: token, fresh: true }).then((items) => {
      if (active) setResult({ key, items: Array.isArray(items) ? items : NO_ITEMS });
    }).catch(() => { if (active) setResult(null); });
    return () => { active = false; };
  }, [key, clubId, token, enabled, preview, previewDay, revision]);
  return result?.key === key ? result.items : NO_ITEMS;
}

export function updateChristmasMetadata(token, clubId) {
  return supabaseRequest('/functions/v1/refresh-christmas-metadata', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: { clubId },
  });
}
