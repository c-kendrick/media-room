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

const predicates = {
  g: (terms, row) => intersects(row.genres, terms),
  k: (terms, row) => intersects(row.keywords, terms),
  c: (terms, row) => intersects(row.countries, terms),
  t: (terms, row) => terms.includes(row.card.type),
  r: (terms, row) => Number(row.card.star_rating) === Number(terms[0]),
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
  if (curated[shelf.id]?.some((key) => key === row.workKey || key === titleIdentity(row.card))) return true;
  return rules.some((alternative) => alternative.every((predicate) => predicate(row)));
}

export function matchHomeShelves(definitions, catalogue) {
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
    const key = row.workKey.includes(':tmdb:') || !row.card.year
      ? row.workKey : known.get(titleIdentity(row.card)) || row.workKey;
    if (!works.has(key)) works.set(key, []);
    works.get(key).push({
      ...row, workKey: key, metadata,
      genres: [...(row.card.genres || []), ...(metadata.genres || [])].map(normalize),
      keywords: (metadata.keywords || []).map(({ name }) => normalize(name)),
      countries: (metadata.countries || []).map(normalize),
    });
  }

  const groups = Array.from(works.values(), (rows) => {
    const representative = rows.reduce((best, row) => representatives(best, row) <= 0 ? best : row);
    const animationAudience = rows.some((row) => row.metadata.adult || row.genres.includes('adult animation'))
      ? 'Adult animation' : rows.some((row) => row.genres.includes('family') || row.genres.includes('kids'))
        ? 'Family animation' : null;
    return { rows, representative, animationAudience, watchlisted: rows.some((row) => row.watchlisted) };
  });
  return definitions.flatMap((shelf) => {
    const rules = compile(shelf.rules);
    const items = groups.flatMap(({ rows, representative, animationAudience, watchlisted }) => {
      const overrides = rows.map((row) => row.overrides?.[shelf.id]);
      if (overrides.includes(false) || (!overrides.includes(true) && !rows.some((row) => matchingRow(shelf, row, rules)))) return [];
      return [{ id: representative.id, card: representative.card, watchlisted,
        audience: shelf.id === 'seasonal-animation' ? animationAudience : null }];
    });
    items.sort((a, b) => Number(b.watchlisted) - Number(a.watchlisted)
      || a.card.title.localeCompare(b.card.title, 'en-AU') || byId(a, b));
    return items.length ? [{ ...shelf, items }] : [];
  });
}
