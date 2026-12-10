// Public catalogue data only. The existing TMDB_API_KEY stays in Supabase secrets.
const REGION = 'AU';
const CACHE_TTL = 24 * 60 * 60 * 1000;
const CACHE_LIMIT = 512;
const MAX_PENDING = 8;
const categories = ['flatrate', 'free', 'ads', 'rent', 'buy'] as const;
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

type MediaType = 'movie' | 'tv';
type Lookup = { type: MediaType; id: number } | { type: MediaType; title: string; year: number };
type TmdbMatch = {
  id: number;
  title?: string;
  original_title?: string;
  name?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
};
type TmdbProvider = { provider_id: number; provider_name: string; logo_path: string | null; display_priority: number };
type Provider = { id: number; name: string; logoPath: string | null };
type RegionResult = Partial<Record<typeof categories[number], TmdbProvider[]>> & { link?: string };
type Availability = { providers: Partial<Record<typeof categories[number], Provider[]>>; link?: string };

const cache = new Map<string, { data: Availability; expiresAt: number }>();
const pending = new Map<string, Promise<Availability>>();

const isTmdbId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2147483647;

function validateLookup(value: unknown): Lookup | null {
  if (!value || typeof value !== 'object') return null;
  const { type, id, title, year } = value as Record<string, unknown>;
  if (type !== 'movie' && type !== 'tv') return null;
  if (id !== undefined) return isTmdbId(id) ? { type, id } : null;
  if (typeof title !== 'string' || !title.trim() || title.length > 300) return null;
  if (typeof year !== 'number' || !Number.isInteger(year) || year < 1800 || year > 2200) return null;
  return { type, title: title.trim(), year };
}

function normalizedTitle(value?: string) {
  return (value || '').normalize('NFKC').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
}

function tmdbFetch(path: string, apiKey: string, params: Record<string, string> = {}) {
  const url = new URL(`https://api.themoviedb.org/3/${path}`);
  url.search = new URLSearchParams({ ...params, api_key: apiKey }).toString();
  return fetch(url, { signal: AbortSignal.timeout(6000) });
}

async function findTmdbId(lookup: Extract<Lookup, { title: string }>, apiKey: string) {
  const yearParam = lookup.type === 'tv' ? 'first_air_date_year' : 'primary_release_year';
  const response = await tmdbFetch(`search/${lookup.type}`, apiKey, { query: lookup.title, [yearParam]: String(lookup.year) });
  if (!response.ok) throw new Error('TMDB search failed');
  const { results, total_pages } = await response.json() as { results: TmdbMatch[]; total_pages: number };
  const expectedTitle = normalizedTitle(lookup.title);
  const matches = new Set(results.filter((match) => {
    const year = match.release_date || match.first_air_date;
    return year?.slice(0, 4) === String(lookup.year)
      && [match.title, match.name, match.original_title, match.original_name].some((title) => normalizedTitle(title) === expectedTitle);
  }).map((match) => match.id).filter(isTmdbId));
  if (total_pages <= 1 && matches.size === 1) return matches.values().next().value;
  return undefined;
}

async function fetchAvailability(lookup: Lookup, apiKey: string): Promise<Availability> {
  const id = 'id' in lookup ? lookup.id : await findTmdbId(lookup, apiKey);
  const providers: Availability['providers'] = {};
  if (!id) return { providers };
  const response = await tmdbFetch(`${lookup.type}/${id}/watch/providers`, apiKey);
  if (response.status === 404) return { providers };
  if (!response.ok) throw new Error('TMDB watch providers failed');
  const { results } = await response.json() as { results: Record<string, RegionResult> };
  const region = results[REGION];
  if (!region) return { providers };

  for (const category of categories) {
    const entries = new Map<number, Provider>();
    const sorted = (region[category] || []).slice().sort((left, right) => left.display_priority - right.display_priority);
    for (const { provider_id: id, provider_name: name, logo_path: logoPath } of sorted) {
      if (!isTmdbId(id) || !name?.trim() || entries.has(id)) continue;
      entries.set(id, { id, name: name.trim(), logoPath: /^\/[a-z0-9_.-]+$/i.test(logoPath || '') ? logoPath : null });
    }
    if (entries.size) providers[category] = [...entries.values()];
  }

  const link = typeof region.link === 'string' && URL.canParse(region.link) ? new URL(region.link) : null;
  return { providers, ...(link?.origin === 'https://www.themoviedb.org' ? { link: link.href } : {}) };
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') return Response.json({ error: 'Method not allowed.' }, { status: 405, headers: cors });

  const lookup = validateLookup(await request.json().catch(() => null));
  if (!lookup) return Response.json({ error: 'Invalid catalogue lookup.' }, { status: 400, headers: cors });

  const key = JSON.stringify('id' in lookup ? lookup : { ...lookup, title: normalizedTitle(lookup.title) });
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return Response.json(cached.data, { headers: cors });
  const unavailable = () => Response.json({ error: 'Availability is temporarily unavailable.' }, { status: 503, headers: cors });

  try {
    let result = pending.get(key);
    if (!result) {
      const apiKey = Deno.env.get('TMDB_API_KEY');
      if (!apiKey || pending.size >= MAX_PENDING) return unavailable();
      result = fetchAvailability(lookup, apiKey).then((data) => {
        cache.delete(key);
        cache.set(key, { data, expiresAt: Date.now() + CACHE_TTL });
        if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
        return data;
      }).finally(() => pending.delete(key));
      pending.set(key, result);
    }
    return Response.json(await result, { headers: cors });
  } catch {
    return unavailable();
  }
});
