export type TmdbType = 'movie' | 'tv';
type Lookup = { type: TmdbType; title: string; year: number };
type TmdbMatch = {
  id: number;
  title?: string;
  original_title?: string;
  name?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
};

function normalizedTitle(value = '') {
  return value.normalize('NFKC').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
}

export function fetchTmdb(path: string, apiKey: string, params: Record<string, string> = {}) {
  const url = new URL('https://api.themoviedb.org/3/' + path);
  url.search = new URLSearchParams({ ...params, api_key: apiKey }).toString();
  return fetch(url, { signal: AbortSignal.timeout(6000) });
}

export async function loadTmdbJson<T>(path: string, apiKey: string, params?: Record<string, string>): Promise<T | null> {
  const response = await fetchTmdb(path, apiKey, params);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('TMDB returned ' + response.status);
  return await response.json() as T;
}

export async function resolveTmdbId(lookup: Lookup, apiKey: string) {
  const yearParam = lookup.type === 'tv' ? 'first_air_date_year' : 'primary_release_year';
  const page = await loadTmdbJson<{ results: TmdbMatch[]; total_pages: number }>('search/' + lookup.type, apiKey, {
    query: lookup.title, [yearParam]: String(lookup.year),
  });
  if (!page || page.total_pages > 1) return undefined;
  const expectedTitle = normalizedTitle(lookup.title);
  const matches = new Set(page.results.filter((match) => {
    const year = match.release_date || match.first_air_date;
    return year?.slice(0, 4) === String(lookup.year)
      && [match.title, match.name, match.original_title, match.original_name].some((title) => normalizedTitle(title) === expectedTitle);
  }).map((match) => match.id).filter((id) => Number.isInteger(id) && id > 0 && id <= 2147483647));
  if (matches.size === 1) return matches.values().next().value;
}
