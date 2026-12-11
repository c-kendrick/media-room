import { matchesOwnership } from './ownership-filter.js';
import { matchesStarRatings } from './star-rating.js';

export function matchesMediaFacets(item, filters, getTags) {
  const { type = [], rating = [], ownership = [], format = [], genre = [], interest = [], shelf = [] } = filters;
  return (!type.length || type.includes(item.type))
    && matchesStarRatings(item.star_rating, rating)
    && matchesOwnership(item.owned, ownership)
    && (!format.length || getTags(item).some((value) => format.includes(value)))
    && (!genre.length || item.genres?.some((value) => genre.includes(value)))
    && (!shelf.length || item.lists?.some((id) => shelf.includes(id)))
    && (!interest.length || interest.some((count) => count === '1'
      ? item.priorities?.length === 1
      : count === String(Math.min(item.demandCount || 0, 4))));
}
