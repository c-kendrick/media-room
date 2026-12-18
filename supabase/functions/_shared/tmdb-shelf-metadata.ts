import type { TmdbType } from './tmdb-identity.ts';

const christmasKeywords = new Set([207317, 260365, 1991, 1441, 255088]);
type Keyword = { id: number; name: string };

export type TmdbShelfDetails = {
  keywords?: { keywords?: Keyword[]; results?: Keyword[] };
  genres?: { name: string }[];
  origin_country?: string[];
  production_countries?: { iso_3166_1: string }[];
  original_language?: string;
  runtime?: number;
  episode_run_time?: number[];
  release_date?: string;
  first_air_date?: string;
  belongs_to_collection?: { id: number };
  adult?: boolean;
  content_ratings?: { results: { iso_3166_1: string; rating: string }[] };
};

export const tmdbShelfResponse = (type: TmdbType) => type === 'tv' ? 'keywords,content_ratings' : 'keywords';

export function tmdbShelfClassification(details: TmdbShelfDetails | null, checkedAt: string) {
  const keywords = details?.keywords?.keywords ?? details?.keywords?.results ?? [];
  const tvRating = details?.content_ratings?.results?.find((entry) => entry.iso_3166_1 === 'US')?.rating;
  return {
    christmas_match: keywords.some(({ id }) => christmasKeywords.has(id)),
    checked_at: checkedAt,
    shelf_checked_at: checkedAt,
    shelf_metadata: details ? {
      keywords,
      genres: details.genres?.map(({ name }) => name),
      countries: [...new Set([...(details.origin_country ?? []),
        ...(details.production_countries ?? []).map((country) => country.iso_3166_1)])],
      language: details.original_language,
      year: Number((details.release_date || details.first_air_date)?.slice(0, 4)) || undefined,
      runtime: details.runtime || details.episode_run_time?.[0],
      collection: details.belongs_to_collection?.id,
      adult: details.adult === true || tvRating === 'TV-MA',
    } : {},
  };
}
