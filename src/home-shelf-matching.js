import { mediaReactionIdentity } from './media-reactions.js';
import { normalizeStarRating } from './star-rating.js';
import { CHRISTMAS_IN_JULY } from './home-shelf-definitions.js';

// Editorial inclusions are intersections with the permitted catalogue. Use
// typed provider IDs where available, or exact official title and release year.
const curated = {
  'seasonal-women': ['film:tmdb:391713', 'film:tmdb:346698'], // BFI: Lady Bird and Barbie credits
  'seasonal-star-wars': [
    // Lucasfilm's movies and series viewing guide.
    ...[11, 1891, 1892, 1893, 1894, 1895, 140607, 181808, 181812, 330459, 348350, 12180]
      .map((id) => 'film:tmdb:' + id),
    ...[4194, 60554, 82856, 83867, 115036, 92830, 202879, 114461, 114479, 114477, 114492]
      .map((id) => 'television:tmdb:' + id),
    'film:star wars:1977', 'film:rogue one: a star wars story:2016', 'television:andor:2022',
    'television:the mandalorian:2019', 'television:ahsoka:2023',
  ],
  'spotlight-debut': ['film:tmdb:15', 'film:tmdb:389'], // BFI and Criterion
  'spotlight-oscars': ['film:tmdb:496243', 'film:tmdb:15'], // Academy winner records
  'spotlight-cult': ['film:tmdb:36685'], // The Rocky Horror Picture Show
  'spotlight-standalone': ['film:tmdb:389'], // Criterion: self-contained adaptation of the 1954 teleplay
  'spotlight-winter': ['film:tmdb:1585', 'film:tmdb:10719', 'film:tmdb:508965'], // BFI festive comfort selections (see docs)
  'spotlight-monochrome': ['film:tmdb:389', 'film:tmdb:15'], // Criterion and BFI
};

const normalize = (text) => String(text || '').normalize('NFKC').toLowerCase()
  .replace(/[‘’]/g, "'").replace(/[-–]/g, ' ').replace(/\s+/g, ' ').trim();
const ruleTerms = (terms) => terms.split('|').map(normalize);
const intersects = (list, terms) => terms.some((term) => list.includes(term));
const titleIdentity = ({ type, title, year }) => type + ':' + normalize(title) + ':' + year;
const byId = (a, b) => a.id.localeCompare(b.id, 'en');
const representatives = (a, b) => Number(Boolean(b.card.owned)) - Number(Boolean(a.card.owned))
  || Number(b.watchlisted) - Number(a.watchlisted)
  || Number(Boolean(b.card.poster_url)) - Number(Boolean(a.card.poster_url)) || byId(a, b);
const pickRepresentative = (rows) => rows.reduce((best, row) => representatives(best, row) <= 0 ? best : row);
const hasRatingRule = (rules) => /(?:^|[;&])r:/.test(rules || '');

function extractTmdbKey(card) {
  const type = card?.type;
  const tmdbType = type === 'film' ? 'movie' : type === 'television' ? 'tv' : null;
  if (!tmdbType) return null;
  const raw = card?.external_ids?.tmdb ?? card?.external_ids?.tmdb_id;
  if (raw == null) return null;
  const value = typeof raw === 'object' ? (raw[tmdbType] ?? raw.id) : raw;
  if (value == null) return null;
  const match = String(value).trim().match(new RegExp(`^(?:${tmdbType}:)?([1-9][0-9]{0,9})$`));
  return match ? `${type}:tmdb:${match[1]}` : null;
}

function tmdbKeyOf(row) {
  return typeof row?.workKey === 'string' && row.workKey.includes(':tmdb:')
    ? row.workKey
    : extractTmdbKey(row?.card ?? row);
}

function recordUnique(map, key, entry) {
  if (!map.has(key)) {
    map.set(key, entry);
    return;
  }
  const existing = map.get(key);
  if (existing === null) return;
  if (existing.rating !== entry.rating || (existing.tmdbKey && entry.tmdbKey && existing.tmdbKey !== entry.tmdbKey)) {
    map.set(key, null);
    return;
  }
  if (!existing.tmdbKey && entry.tmdbKey) map.set(key, { ...existing, tmdbKey: entry.tmdbKey });
}

function buildViewerRatingIndex(viewerEntries) {
  const byCanonical = new Map();
  const byTmdb = new Map();
  const byTitle = new Map();
  const byReaction = new Map();
  const sorted = [...viewerEntries]
    .filter((entry) => normalizeStarRating(entry?.card?.star_rating) !== null)
    .sort(representatives);
  for (const entry of sorted) {
    const card = entry.card;
    const rating = normalizeStarRating(card.star_rating);
    const canonicalId = entry.canonicalTitleId || card?.canonical_title_id || null;
    const tmdbKey = tmdbKeyOf(entry);
    const record = { rating, tmdbKey };
    if (canonicalId && !byCanonical.has(canonicalId)) byCanonical.set(canonicalId, rating);
    if (tmdbKey && !byTmdb.has(tmdbKey)) byTmdb.set(tmdbKey, rating);
    if (card.year != null && card.year !== '') {
      recordUnique(byTitle, titleIdentity(card), record);
      recordUnique(byReaction, mediaReactionIdentity(card), record);
    }
  }
  return { byCanonical, byTmdb, byTitle, byReaction };
}

function lookupViewerRating(index, card, explicitTmdbKey = null, explicitCanonicalId = null) {
  const canonicalId = explicitCanonicalId || card?.canonical_title_id || null;
  if (canonicalId && index.byCanonical.has(canonicalId)) return index.byCanonical.get(canonicalId);
  const tmdbKey = explicitTmdbKey || extractTmdbKey(card);
  if (tmdbKey && index.byTmdb.has(tmdbKey)) return index.byTmdb.get(tmdbKey);
  if (card?.year != null && card.year !== '') {
    const titleKey = titleIdentity(card);
    const candidate = index.byTitle.has(titleKey)
      ? index.byTitle.get(titleKey)
      : index.byReaction.get(mediaReactionIdentity(card));
    if (candidate && !(tmdbKey && candidate.tmdbKey && tmdbKey !== candidate.tmdbKey)) {
      return candidate.rating;
    }
  }
  return null;
}

const predicates = {
  g: (terms, row) => intersects(row.genres, terms),
  k: (terms, row) => intersects(row.keywords, terms),
  c: (terms, row) => intersects(row.countries, terms),
  t: (terms, row) => terms.includes(row.card.type),
  r: (terms, row) => {
    const rating = normalizeStarRating(row.card.star_rating);
    return rating !== null && terms.some((term) => rating === Number(term));
  },
  y: (terms, row) => {
    const [before, after] = terms[0].split(' ').map(Number);
    const year = row.card.year || row.metadata.year;
    return year >= before && year <= after;
  },
  p: ([rule], row) => rule === 'non us'
    // Mixed US/non-US productions are omitted from Beyond Hollywood.
    ? Boolean(row.countries.length && !row.countries.includes('us'))
    : /^[a-z]{2}$/i.test(row.metadata.language ?? '') && row.metadata.language !== 'en' && row.metadata.language !== 'xx',
};

function compile(rules) {
  return (rules || '').split(';').filter(Boolean).map((alternative) => alternative.split('&').map((clause) => {
    const [type, values] = clause.split(':');
    const terms = ruleTerms(values);
    return (row) => predicates[type](terms, row);
  }));
}

function matchingRow(shelf, row, rules) {
  if (shelf.id === 'seasonal-christmas') return row.christmasMatch;
  if (curated[shelf.id]?.some((key) => key === row.workKey || key === row.legacyWorkKey || key === titleIdentity(row.card))) return true;
  return rules.some((alternative) => alternative.every((predicate) => predicate(row)));
}

function christmasInJulyPriority(rows) {
  const screen = rows.filter(({ card }) => card.type === 'film' || card.type === 'television');
  const australian = screen.some(({ countries }) => countries.includes('au'));
  const christmas = screen.some(({ christmasMatch }) => christmasMatch);
  if (christmas) return australian ? 0 : 1;
  return australian ? 2 : null;
}

export function attachViewerRatingsToSeasonalRows(rows, viewerItems = [], viewerCollectionId = null) {
  if (!Array.isArray(rows)) return rows;
  if (!viewerCollectionId) return rows.map((row) => ({ ...row, viewerStarRating: null }));
  const index = buildViewerRatingIndex(
    (viewerItems || []).map((item) => ({
      id: String(item.id || ''), watchlisted: false, workKey: extractTmdbKey(item),
      canonicalTitleId: item.canonical_title_id || null, card: item,
    })),
  );
  return rows.map((row) => ({
    ...row,
    viewerStarRating: row.card?.collection_id === viewerCollectionId
      ? normalizeStarRating(row.card.star_rating)
      : lookupViewerRating(index, row.card || {}, tmdbKeyOf(row), row.canonicalTitleId || row.card?.canonical_title_id || null),
  }));
}

export function matchHomeShelves(definitions, catalogue, { viewerCollectionId = null } = {}) {
  const works = new Map();
  const known = new Map();
  for (const row of catalogue) {
    if (!row.card.year || !row.workKey.includes(':tmdb:')) continue;
    const identity = titleIdentity(row.card);
    const previous = known.get(identity);
    known.set(identity, previous === undefined || previous === row.workKey ? row.workKey : null);
  }
  for (const row of catalogue) {
    const metadata = row.metadata || {};
    const canonicalId = row.canonicalTitleId || row.card?.canonical_title_id || null;
    const legacyKey = row.workKey.includes(':tmdb:') || !row.card.year
      ? row.workKey : known.get(titleIdentity(row.card)) || row.workKey;
    const groupKey = canonicalId ? `canonical:${canonicalId}` : legacyKey;
    if (!works.has(groupKey)) works.set(groupKey, []);
    works.get(groupKey).push({
      ...row, workKey: legacyKey, legacyWorkKey: row.workKey, canonicalTitleId: canonicalId, metadata,
      genres: [...(row.card.genres || []), ...(metadata.genres || [])].map(normalize),
      keywords: (metadata.keywords || []).map(({ name }) => normalize(name)),
      countries: (metadata.countries || []).map(normalize),
    });
  }

  const viewerIndex = viewerCollectionId
    ? buildViewerRatingIndex([...works.values()].flat().filter((row) => row.card?.collection_id === viewerCollectionId))
    : null;

  const groups = Array.from(works.entries(), ([key, rows]) => {
    const representative = pickRepresentative(rows);
    const animationAudience = rows.some((row) => row.metadata.adult || row.genres.includes('adult animation'))
      ? 'Adult animation' : rows.some((row) => row.genres.includes('family') || row.genres.includes('kids'))
        ? 'Family animation' : null;
    let viewerStarRating = null;
    if (viewerCollectionId) {
      const viewerRows = rows.filter((row) => row.card?.collection_id === viewerCollectionId);
      const ratedViewerRows = viewerRows.filter((row) => normalizeStarRating(row.card?.star_rating) !== null);
      if (ratedViewerRows.length) {
        viewerStarRating = normalizeStarRating(pickRepresentative(ratedViewerRows).card.star_rating);
      } else if (!viewerRows.length && viewerIndex) {
        const explicitTmdbKey = rows.find((row) => row.workKey.includes(':tmdb:'))?.workKey || null;
        const explicitCanonicalId = key.startsWith('canonical:') ? key.slice(10) : null;
        for (const row of rows) {
          const matched = lookupViewerRating(viewerIndex, row.card, explicitTmdbKey, explicitCanonicalId);
          if (matched !== null) {
            viewerStarRating = matched;
            break;
          }
        }
      }
    }
    return { rows, representative, animationAudience, viewerStarRating, watchlisted: rows.some((row) => row.watchlisted) };
  });
  return definitions.flatMap((shelf) => {
    const rules = compile(shelf.rules);
    const ratingBased = hasRatingRule(shelf.rules);
    const christmasInJuly = shelf.id === CHRISTMAS_IN_JULY.id;
    const items = groups.flatMap(({ rows, representative, animationAudience, viewerStarRating, watchlisted }) => {
      const overrides = rows.map((row) => row.overrides?.[shelf.id]);
      if (overrides.includes(false)) return [];
      const priority = christmasInJuly ? christmasInJulyPriority(rows) : 0;
      if (priority === null) return [];
      let chosen;
      if (ratingBased) {
        const matchingRows = rows.filter((row) => matchingRow(shelf, row, rules));
        if (!overrides.includes(true) && !matchingRows.length) return [];
        chosen = matchingRows.length ? pickRepresentative(matchingRows) : representative;
      } else {
        if (!christmasInJuly && !overrides.includes(true) && !rows.some((row) => matchingRow(shelf, row, rules))) return [];
        chosen = representative;
      }
      return [{ id: chosen.id, card: chosen.card, watchlisted, viewerStarRating, priority,
        audience: shelf.id === 'seasonal-animation' ? animationAudience : null }];
    });
    items.sort((a, b) => a.priority - b.priority || Number(b.watchlisted) - Number(a.watchlisted)
      || a.card.title.localeCompare(b.card.title, 'en-AU') || byId(a, b));
    return items.length ? [{ ...shelf, items: items.map(({ priority, ...item }) => item) }] : [];
  });
}
