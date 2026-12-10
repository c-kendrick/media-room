import { supabaseRequest } from './supabase.js';

export const WATCH_PROVIDER_CATEGORIES = [
  ['flatrate', 'Subscription'],
  ['free', 'Free'],
  ['ads', 'Ad-supported'],
  ['rent', 'Rent'],
  ['buy', 'Buy'],
];

const CACHE_KEY = 'media-room:watch-providers:au:v1';
const CACHE_TTL = 24 * 60 * 60 * 1000;
const CACHE_LIMIT = 100;
const requests = new Map();
let cache;

export function watchProviderLookup(item, title, detailsPending) {
  const type = item.type === 'television' ? 'tv' : 'movie';
  const ids = item.external_ids;
  const tmdb = ids?.tmdb ?? ids?.tmdb_id;
  const value = tmdb && typeof tmdb === 'object' ? tmdb[type] ?? tmdb.id : tmdb;
  const match = /^(?:(movie|tv):)?([1-9]\d{0,9})$/.exec(String(value ?? '').trim());
  if (match && Number(match[2]) <= 2147483647) return { type: match[1] || type, id: Number(match[2]) };
  if (detailsPending) return null;
  const year = Number(item.year);
  const searchableTitle = title.trim();
  if (!Number.isInteger(year) || year < 1800 || year > 2200 || !searchableTitle || searchableTitle.length > 300) return null;
  return { type, title: searchableTitle, year };
}

export function loadWatchProviders(key) {
  if (!cache) {
    try {
      cache = new Map(JSON.parse(window.sessionStorage.getItem(CACHE_KEY) || '[]'));
    } catch {
      cache = new Map();
    }
  }
  const cached = cache.get(key);
  if (cached?.expiresAt > Date.now()) return Promise.resolve(cached.data);
  if (requests.has(key)) return requests.get(key);

  const request = supabaseRequest('/functions/v1/watch-providers', { method: 'POST', body: JSON.parse(key) })
    .then((data) => {
      cache.delete(key);
      cache.set(key, { data, expiresAt: Date.now() + CACHE_TTL });
      while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
      try {
        window.sessionStorage.setItem(CACHE_KEY, JSON.stringify([...cache]));
      } catch {
        // The in-memory cache still works when browser storage is blocked.
      }
      return data;
    })
    .finally(() => requests.delete(key));
  requests.set(key, request);
  return request;
}
