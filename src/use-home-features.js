import { useEffect, useMemo, useRef, useState } from 'react';
import { CHRISTMAS, eventInSeason, nextSydneyMidnight, sydneyCalendarDay } from './home-update.js';
import { aprilFoolsThemeForDay, christmasInJulyThemeForDay, easterThemeForDay, halloweenThemeForDay, newYearThemeForDay, valentineThemeForDay } from './home-shelf-calendar.js';
import { FEATURES } from './feature-releases.js';
import { supabaseRequest, supabaseRpc } from './supabase.js';
import { homeAccessDenied, readHomeSection } from './use-home-section.js';

const EMPTY = Object.freeze({});
const SEASONAL_THEMES = [
  ['halloween_theme', halloweenThemeForDay],
  ['april_fools_theme', aprilFoolsThemeForDay],
  ['easter_theme', easterThemeForDay],
  ['valentine_theme', valentineThemeForDay],
  ['new_year_theme', newYearThemeForDay],
  ['christmas_in_july', christmasInJulyThemeForDay],
];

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
        const value = await readHomeSection('get_home_features', {}, token);
        if (active && request === requestVersion.current) {
          setConfig((previous) => previous?.token === token
            && previous?.value?.admin === value?.admin
            && JSON.stringify(previous?.value) === JSON.stringify(value)
            ? previous : { token, value });
        }
      } catch (error) {
        if (active && request === requestVersion.current) {
          setConfig((old) => old?.token === token && !homeAccessDenied(error) ? old : { token, value: null });
        }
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
  // Resolve previews first so disabling one restores the next preview or calendar theme.
  const seasonalTheme = SEASONAL_THEMES.find(([id]) => preview[id] === true && enabled(id))?.[0]
    ?? SEASONAL_THEMES.find(([id, inSeason]) => live[id] === true && enabled(id) && inSeason(day))?.[0];
  const christmasInJulyShelf = enabled('christmas_in_july')
    && (preview.christmas_in_july === true || christmasInJulyThemeForDay(day));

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
    pending: available && (!config || config.token !== token),
    theme: season && !seasonalTheme, shelf: season,
    newYearTheme: seasonalTheme === 'new_year_theme',
    valentineTheme: seasonalTheme === 'valentine_theme',
    easterTheme: seasonalTheme === 'easter_theme',
    aprilFoolsTheme: seasonalTheme === 'april_fools_theme',
    halloweenTheme: seasonalTheme === 'halloween_theme',
    christmasInJulyTheme: seasonalTheme === 'christmas_in_july', christmasInJulyShelf,
  };
}

function useFeatureAvailability(rpc, { token, enabled, preview, clubId, active: visible = true }, nextCheck) {
  const [result, setResult] = useState(null);
  const scope = useMemo(() => ({ token, preview, clubId, enabled }), [token, preview, clubId, enabled]);

  useEffect(() => {
    if (!enabled || !token || !visible) return;
    let active = true;
    let pending = false;
    let timer;
    const refresh = async () => {
      clearTimeout(timer);
      if (pending || document.hidden) return;
      pending = true;
      let value = null;
      try {
        value = await readHomeSection(rpc, {
          device_preview: preview,
          ...(clubId ? { target_club_id: clubId } : {}),
        }, token);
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
  }, [rpc, scope, visible, nextCheck]);

  return result?.scope === scope ? result : null;
}

const nextArchiveCheck = () => 60_000;

export function useWrappedArchiveAvailability(options) {
  const result = useFeatureAvailability('has_accessible_wrapped_archive', options, nextArchiveCheck);
  return { available: result?.value === true, pending: Boolean(options.enabled && options.token && !result) };
}

const retryActivityAvailability = (value) => value?.recording_active === true ? null : 60_000;

export function useMediaActivityAvailability(options) {
  return useFeatureAvailability('get_media_activity_availability', options, retryActivityAvailability)?.value;
}

export function refreshShelfMatches(token, clubId, position) {
  return supabaseRequest('/functions/v1/refresh-shelf-matches', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: { clubId, ...position },
  });
}
