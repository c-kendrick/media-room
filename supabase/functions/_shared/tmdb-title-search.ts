import { loadTmdbJson, type TmdbType } from './tmdb-identity.ts';
import { tmdbShelfResponse, type TmdbShelfDetails } from './tmdb-shelf-metadata.ts';

export type ScreenType = 'film' | 'television';
type TmdbTitle = {
  id: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  overview?: string;
};
export type TmdbItemDetails = TmdbTitle & TmdbShelfDetails & {
  credits?: { crew?: { job?: string; name?: string }[] };
  created_by?: { name?: string }[];
};

export function isTmdbItemId(id: unknown): id is number {
  return typeof id === 'number' && Number.isInteger(id) && id > 0 && id <= 2147483647;
}

function titleCard(title: TmdbTitle, endpoint: TmdbType) {
  const movie = endpoint === 'movie';
  const name = (movie ? title.title : title.name)?.trim();
  if (!name || !isTmdbItemId(title.id)) return null;
  const year = Number((movie ? title.release_date : title.first_air_date)?.slice(0, 4));
  return {
    tmdb_id: title.id,
    type: (movie ? 'film' : 'television') as ScreenType,
    title: name,
    year: year >= 1000 && year <= 3000 ? year : null,
    poster_url: title.poster_path ? 'https://image.tmdb.org/t/p/w780' + title.poster_path : null,
  };
}

export function tmdbItemFields(detail: TmdbItemDetails, endpoint: TmdbType, year: number | null) {
  const directors = (detail.credits?.crew || []).filter(({ job }) => job === 'Director').map(({ name }) => name).filter(Boolean);
  const creators = (detail.created_by || []).map(({ name }) => name).filter(Boolean);
  return {
    year, director: directors.join(', ') || null, creator: creators.join(', ') || null,
    description: detail.overview || null,
    genres: (detail.genres || []).map(({ name }) => name).filter(Boolean),
    runtime: endpoint === 'tv' ? detail.episode_run_time?.[0] || null : detail.runtime || null,
  };
}

export async function searchTmdbTitles(query: string, key: string) {
  const page = await loadTmdbJson<{ results: (TmdbTitle & { media_type?: string })[] }>('search/multi', key, {
    query, include_adult: 'false',
  });
  const matches = (page?.results || []).flatMap((row) => {
    if (row.media_type !== 'movie' && row.media_type !== 'tv') return [];
    const card = titleCard(row, row.media_type);
    if (!card) return [];
    const original = row.media_type === 'movie' ? row.original_title : row.original_name;
    return [{ ...card, original_title: original && original !== card.title ? original : null, overview: row.overview || '' }];
  });
  return [...new Map(matches.map((match) => [match.type + ':' + match.tmdb_id, match])).values()].slice(0, 15);
}

export async function getTmdbTitle(type: ScreenType, id: number, key: string) {
  const endpoint = type === 'film' ? 'movie' : 'tv';
  const detail = await loadTmdbJson<TmdbItemDetails>(endpoint + '/' + id, key, {
    append_to_response: 'credits,' + tmdbShelfResponse(endpoint),
  });
  if (!detail || detail.id !== id) return null;
  const card = titleCard(detail, endpoint);
  return card ? { detail, match: { ...card, details: tmdbItemFields(detail, endpoint, card.year) } } : null;
}
