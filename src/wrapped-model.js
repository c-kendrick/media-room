import { buildPriorityStampInterests, buildTopmostWatchlistItems } from './supabase-data.js';
import { buildWatchGroupIdentities } from './watch-demand.js';
import { mediaReactionIdentity } from './media-reactions.js';

// The 2026 archive replays this model for presentation version 1.
// Retain its metric definitions when introducing a later version.
const names = (key) => ({ film: 'Films', television: 'Television', book: 'Books', game: 'Games', other: 'Other' })[key] || key;
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const byTitle = (a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
const validRating = (item) => Number(item.star_rating) >= 0.5 && Number(item.star_rating) <= 5;
const knownRuntime = (item) => item.type === 'film' && Number(item.runtime) > 0;
const countOverlap = (a, b) => [...a].filter((key) => b.has(key));
const groupKey = (id, other) => id < other ? id + '/' + other : other + '/' + id;
const mediaKeys = (items) => new Set(items.map((item) => item.work));
const metric = (id, label, value, titles = [], unit = 'titles', coverage = null) => ({ id, label, value, titles, unit, coverage });
export const declaredGamePlatforms = {
  ownership_switch: ['switch', 'Nintendo Switch'],
  ownership_switch_2: ['switch_2', 'Nintendo Switch 2'],
  ownership_ps5: ['ps5', 'PlayStation 5'],
  ownership_pc: ['pc', 'PC'],
};

function workGroups(items, matches) {
  const eligible = new Set(items.map((item) => item.id));
  const edges = new Set(matches.map(([a, b]) => groupKey(a, b)));
  const roots = new Map(items.map((item) => [item.id, item.id]));
  const groups = new Map(items.map((item) => [item.id, [item.id]]));
  for (const [a, b] of matches) {
    if (!eligible.has(a) || !eligible.has(b)) continue;
    const first = roots.get(a);
    const second = roots.get(b);
    if (first === second) continue;
    const left = groups.get(first);
    const right = groups.get(second);
    // A sparse record must never bridge two otherwise incompatible works.
    if (!left.every((id) => right.every((other) => edges.has(groupKey(id, other))))) continue;
    const root = first < second ? first : second;
    const merged = [...left, ...right];
    groups.delete(first);
    groups.delete(second);
    groups.set(root, merged);
    for (const id of merged) roots.set(id, root);
  }
  return roots;
}

function representative(records) {
  const ranked = [...records].sort((a, b) =>
    Number(Boolean(b.poster_url)) - Number(Boolean(a.poster_url)) || byTitle(a, b));
  const rating = records.filter(validRating).sort((a, b) =>
    String(b.updated_at || '').localeCompare(String(a.updated_at || '')) || byTitle(a, b))[0];
  return {
    ...ranked[0],
    runtime: ranked.find(knownRuntime)?.runtime ?? null,
    genres: [...new Set(ranked.flatMap((item) => item.genres ?? []))],
    platforms: [...new Set(ranked.flatMap((item) => item.platforms ?? []))],
    owned: ranked.some((item) => item.owned),
    star_rating: rating ? Number(rating.star_rating) : null,
  };
}

function grouped(items, key) {
  const map = new Map();
  for (const item of items) {
    for (const value of new Set([key(item)].flat().filter((v) => v !== null && v !== undefined && v !== ''))) {
      if (!map.has(value)) map.set(value, []);
      map.get(value).push(item);
    }
  }
  return map;
}

function unique(items) {
  return [...grouped(items, (item) => item.work).values()].map(representative).sort(byTitle);
}

const countGroups = (items, key, label = String) => [...grouped(items, key)].map(([value, titles]) =>
  ({ key: value, label: label(value), value: titles.length, titles }))
  .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));

const totalRuntime = (films) => films.filter(knownRuntime).reduce((total, item) => total + Number(item.runtime), 0);
const decade = (item) => item.year ? Math.floor(item.year / 10) * 10 : null;

function shelfTitles(shelf, itemsByShelf) {
  return unique(itemsByShelf.get(shelf.id) || []);
}

function personModel(person, records, shelves, libraries, memberships, sources, reactions, year) {
  const works = unique(records);
  const recordById = new Map(records.map((item) => [item.id, item]));
  const itemsByShelf = new Map();
  for (const { shelf_id, media_item_id } of memberships) {
    const item = recordById.get(media_item_id);
    if (!item) continue;
    if (!itemsByShelf.has(shelf_id)) itemsByShelf.set(shelf_id, []);
    itemsByShelf.get(shelf_id).push(item);
  }
  const shelfById = new Map(shelves.map((shelf) => [shelf.id, shelf]));
  const sourceItems = (classification, sourceYear) => sources
    .filter((source) => shelfById.has(source.shelf_id) && source.classification === classification
      && (sourceYear === undefined || source.history_year === sourceYear))
    .flatMap((source) => itemsByShelf.get(source.shelf_id) || []);
  const hasSource = (classification, sourceYear) => sources.some((source) =>
    shelfById.has(source.shelf_id) && source.classification === classification && source.history_year === sourceYear);
  const rated = works.filter(validRating);
  const lowestRated = [...rated].sort((a, b) => a.star_rating - b.star_rating || byTitle(a, b)).slice(0, 7);
  const byWork = new Map(works.map((item) => [item.work, item]));
  const workFor = (record) => byWork.get(record.work) || record;
  const viewing = unique(sourceItems('watched', year));
  const films = viewing.filter((item) => item.type === 'film').map(workFor);
  const television = viewing.filter((item) => item.type === 'television').map(workFor);
  const hasViewing = hasSource('watched', year);
  const platformOwnership = Object.entries(declaredGamePlatforms).map(([classification, [id, label]]) => {
    const titles = unique(sourceItems(classification).filter((item) => item.type === 'game'));
    return metric('game.owned.' + id, 'Games owned on ' + label,
      hasSource(classification, 0) ? titles.length : null, titles);
  });
  const owned = unique([...works.filter((item) => item.owned), ...sourceItems('ownership'),
    ...platformOwnership.flatMap((row) => row.titles)]);
  const watchlist = unique(shelves.filter((shelf) => shelf.included).flatMap((shelf) => shelfTitles(shelf, itemsByShelf)));
  const hasWatchlist = shelves.some((shelf) => shelf.included);
  const reacted = (kind) => new Set(reactions.filter((reaction) => reaction.user_id === person.id && reaction.kind === kind)
    .map((reaction) => reaction.work).filter(Boolean));
  const loves = reacted('like');
  const priorities = reacted('priority');
  const lovesByWork = works.filter((item) => loves.has(item.work));
  const prioritiesByWork = works.filter((item) => priorities.has(item.work));
  const hasCatalogue = libraries.length > 0;
  const history = [...new Set(sources.filter((source) => source.classification === 'watched' && shelfById.has(source.shelf_id))
    .map((source) => source.history_year))].sort().map((historyYear) => {
    const titles = unique(sourceItems('watched', historyYear)).filter((item) => item.type === 'film').map(workFor);
    return { year: historyYear, value: titles.length, titles };
  });
  const datedFilms = unique(sourceItems('watched', year).filter((item) =>
    item.type === 'film' && item.logged_on?.startsWith(year + '-')));
  const recordedViewing = mediaKeys(unique([...sourceItems('watched'), ...sourceItems('previous'), ...sourceItems('watched_history')]));
  const filmRuntime = films.filter(knownRuntime);
  const filmRatings = films.filter(validRating);
  const knownReleases = films.filter((item) => item.year).sort((a, b) => a.year - b.year || byTitle(a, b));
  const byRuntime = [...filmRuntime].sort((a, b) => a.runtime - b.runtime || byTitle(a, b));
  const extremes = [
    ['Shortest logged film', byRuntime[0], byRuntime[0]?.runtime, 'minutes'],
    ['Longest logged film', byRuntime.at(-1), byRuntime.at(-1)?.runtime, 'minutes'],
    ['Oldest logged film', knownReleases[0], knownReleases[0]?.year, 'release year'],
    ['Newest logged film', knownReleases.at(-1), knownReleases.at(-1)?.year, 'release year'],
  ].filter(([, item]) => item).map(([label, item, value, unit]) => ({ label, item, value, unit }));
  const books = works.filter((item) => item.type === 'book');
  const games = works.filter((item) => item.type === 'game');
  const read = unique(sourceItems('read', year)).filter((item) => item.type === 'book').map(workFor);
  const played = unique(sourceItems('played', year)).filter((item) => item.type === 'game').map(workFor);
  const queue = unique(sourceItems('queue'));
  const current = unique(sourceItems('current'));
  const curated = unique(sourceItems('favourites'));
  const recommendationShelves = sources.filter((source) => source.classification === 'recommendations' && shelfById.has(source.shelf_id))
    .map((source) => shelfById.get(source.shelf_id))
    .map((shelf) => ({ label: shelf.name, titles: shelfTitles(shelf, itemsByShelf) }));
  const recommendations = unique(recommendationShelves.flatMap((shelf) => shelf.titles));
  const fiveStars = rated.filter((item) => item.star_rating === 5);
  const genres = countGroups(works, (item) => item.genres);
  const decades = countGroups(works, decade, (value) => value + 's').sort((a, b) => a.key - b.key);
  const watchKnown = watchlist.filter((item) => recordedViewing.has(item.work));
  const outstandingLoves = watchlist.filter((item) => loves.has(item.work));
  const outstandingPriority = watchlist.filter((item) => priorities.has(item.work));
  const both = outstandingLoves.filter((item) => priorities.has(item.work));
  const retro = unique(history.filter((row) => row.year < year).flatMap((row) => row.titles)
    .filter((item) => item.created_at?.slice(0, 4) === String(year)));
  const ratingsCoverage = { observed: rated.length, eligible: works.length };
  const runtimeCoverage = { observed: filmRuntime.length, eligible: films.length };
  const shelfSizes = shelves.map((shelf) => ({ label: shelf.name, titles: shelfTitles(shelf, itemsByShelf) }))
    .map((entry) => ({ ...entry, value: entry.titles.length })).sort((a, b) => b.value - a.value);
  const librarySizes = libraries.map((library) => ({ label: library.name, titles: unique(records.filter((record) => record.library_id === library.id)) }))
    .map((entry) => ({ ...entry, value: entry.titles.length })).sort((a, b) => b.value - a.value);
  const activity = [
    [films.length, 15, 'The Cinema Regular', 'films logged as watched'],
    [television.length, 8, 'The Serial Viewer', 'series in your viewing log'],
    [read.length, 8, 'The Page Turner', 'books logged as read'],
    [played.length, 10, 'The High-Score Hunter', 'games logged as played'],
  ].filter(([count, threshold]) => count >= threshold).sort((a, b) => b[0] - a[0])[0];
  const personality = activity ? [activity[2], wrappedValue(activity[0]) + ' ' + activity[3] + ' in ' + year]
    : games.length >= 20 && games.length >= books.length ? ['The Game Curator', wrappedValue(games.length) + ' games in your collection']
      : books.length >= 20 ? ['The Stacks Keeper', wrappedValue(books.length) + ' books in your collection']
        : loves.size >= 10 && loves.size >= rated.length ? ['The Enthusiast', wrappedValue(loves.size) + ' titles you marked as Loved']
          : rated.length >= 10 ? ['The Rating Regular', wrappedValue(rated.length) + ' unique titles you rated']
            : genres[0] ? ['The Genre Scout', genres[0].label + ' is your most collected genre']
              : ['The Founding Member', 'You have a seat in the first Media Room programme'];
  const mediaMetrics = (type, label) => [
    ['owned', label + ' owned', owned, hasCatalogue],
    ['queue', label + ' queued', queue, queue.length > 0],
    ['current', type === 'book' ? 'Currently reading' : 'Currently playing', current, current.some((item) => item.type === type)],
    ['loved', label + ' you Loved', lovesByWork, hasCatalogue],
    ['five_stars', 'Five-star ' + label.toLowerCase(), fiveStars, rated.some((item) => item.type === type)],
  ].map(([id, description, list, eligible]) => {
    const entries = list.filter((item) => item.type === type);
    return metric(type + '.' + id, description, eligible ? entries.length : null, entries);
  });
  return {
    ...person, works, rated, lowestRated, films, television, history, datedFilms, watchlist, watchKnown, recordedViewing, loves, priorities, hasWatchlist,
    genres, decades, shelfSizes, librarySizes, personality, extremes, records: records.length, owned, games, books, hasCatalogue, hasViewing,
    recommendationShelves,
    months: countGroups(datedFilms, (item) => item.logged_on.slice(0, 7), (value) =>
      new Intl.DateTimeFormat('en-AU', { month: 'long', timeZone: 'UTC' }).format(new Date(value + '-01T00:00:00Z'))).sort((a, b) => a.key.localeCompare(b.key)),
    types: countGroups(works, (item) => item.type, names),
    directors: countGroups(films, (item) => item.director || item.creator),
    filmGenres: countGroups(films, (item) => item.genres),
    authors: countGroups(books, (item) => item.creator),
    platforms: countGroups(games, (item) => item.platforms),
    formats: countGroups(works, (item) => item.format),
    ratingSpread: countGroups(rated, (item) => item.star_rating, (value) => value + ' ★').sort((a, b) => a.key - b.key),
    viewingRatingSpread: countGroups(filmRatings, (item) => item.star_rating, (value) => value + ' ★').sort((a, b) => a.key - b.key),
    metrics: [
      metric('catalogue.unique', 'Unique titles collected', hasCatalogue ? works.length : null, works),
      metric('catalogue.records', 'Catalogue records', hasCatalogue ? records.length : null, [], 'records'),
      metric('catalogue.libraries', 'Libraries', hasCatalogue ? libraries.length : null, [], 'libraries'),
      metric('catalogue.shelves', 'Shelves', hasCatalogue ? shelves.length : null, [], 'shelves'),
      metric('catalogue.owned', 'Items owned', hasCatalogue ? owned.length : null, owned),
      metric('catalogue.books', 'Books collected', hasCatalogue ? books.length : null, books),
      metric('catalogue.games', 'Games collected', hasCatalogue ? games.length : null, games),
      metric('history.films', 'Films logged as watched', hasViewing ? films.length : null, films),
      metric('history.television', 'Series logged as watched', hasViewing ? television.length : null, television),
      metric('history.runtime', 'Known film runtime', hasViewing && filmRuntime.length ? totalRuntime(films) : null, filmRuntime, 'minutes', runtimeCoverage),
      metric('history.dated', 'Films with individual 2026 dates', hasViewing ? datedFilms.length : null, datedFilms, 'titles', { observed: datedFilms.length, eligible: films.length }),
      metric('history.books', 'Books logged as read', hasSource('read', year) ? read.length : null, read),
      metric('history.games', 'Games logged as played', hasSource('played', year) ? played.length : null, played),
      metric('history.retro', 'Earlier viewing catalogued in 2026', history.some((row) => row.year < year) ? retro.length : null, retro),
      metric('history.fresh_films', '2026 releases in the viewing logs', hasViewing ? films.filter((item) => item.year === year).length : null, films.filter((item) => item.year === year)),
      metric('rating.count', 'Titles rated', rated.length, rated, 'titles', ratingsCoverage),
      metric('rating.mean', 'Mean personal rating', mean(rated.map((item) => item.star_rating)), rated, 'stars', ratingsCoverage),
      metric('rating.five_stars', 'Five-star titles', rated.length ? fiveStars.length : null, fiveStars, 'titles', ratingsCoverage),
      metric('rating.viewing', 'Mean rating for logged films', mean(filmRatings.map((item) => item.star_rating)), filmRatings, 'stars', { observed: filmRatings.length, eligible: films.length }),
      metric('reaction.love', 'Titles marked as Loved', hasCatalogue ? loves.size : null, lovesByWork),
      metric('reaction.priority', 'Explicit Priority Stamps', hasCatalogue ? priorities.size : null, prioritiesByWork),
      metric('watchlist.unique', 'Watchlist titles', hasWatchlist ? watchlist.length : null, watchlist),
      metric('watchlist.runtime', 'Known watchlist film runtime', watchlist.some(knownRuntime) ? totalRuntime(watchlist) : null, watchlist.filter(knownRuntime), 'minutes', { observed: watchlist.filter(knownRuntime).length, eligible: watchlist.filter((item) => item.type === 'film').length }),
      metric('watchlist.loved', 'Loved and watchlisted', hasWatchlist ? outstandingLoves.length : null, outstandingLoves),
      metric('watchlist.priority', 'Outstanding Priority Stamps', hasWatchlist ? outstandingPriority.length : null, outstandingPriority),
      metric('watchlist.both', 'Loved and Priority Stamped', hasWatchlist ? both.length : null, both),
      metric('watchlist.previously_viewed', 'Watchlist works also in the viewing logs',
        history.length || hasSource('previous', 0) || hasSource('watched_history', 0) ? watchKnown.length : null, watchKnown),
      metric('catalogue.queue', 'Queued titles', queue.length || null, queue),
      metric('catalogue.favourites', 'Curated favourites', hasSource('favourites', 0) ? curated.length : null, curated),
      metric('catalogue.recommendations', 'Recommended titles', hasSource('recommendations', 0) ? recommendations.length : null, recommendations),
      ...mediaMetrics('book', 'Books'), ...mediaMetrics('game', 'Games'),
      ...platformOwnership,
    ],
  };
}

function awardsFor(people, shared, reactions, byWork) {
  const personAward = (group, name, subtitle, id, noun) => {
    const entries = people.map((person) => ({ person, row: person.metrics.find((row) => row.id === id) }))
      .filter(({ row }) => row?.value > 0).sort((a, b) => b.row.value - a.row.value);
    const high = entries[0]?.row;
    if (!high) return null;
    const winners = entries.filter(({ row }) => row.value === high.value).map(({ person }) => person);
    return { group, name, subtitle, winners: winners.map((person) => person.name), winnerIds: winners.map((person) => person.id),
      value: high.value, evidence: [wrappedValue(high.value, high.unit), noun].filter(Boolean).join(' ') };
  };
  const workAward = (name, subtitle, entries, describe) => {
    if (!entries.length) return null;
    const [lead] = entries;
    const titles = entries.filter((entry) => entry.score === lead.score && entry.sample === lead.sample).map((entry) => entry.item);
    return { group: 'titles', name, subtitle, winners: titles.map((item) => item.title), titles, evidence: describe(lead) };
  };
  const titleLoves = new Map();
  for (const { kind, work, user_id } of reactions) {
    if (kind !== 'like' || !byWork.has(work)) continue;
    if (!titleLoves.has(work)) titleLoves.set(work, new Set());
    titleLoves.get(work).add(user_id);
  }
  const loved = [...titleLoves].filter(([, voters]) => voters.size >= 2)
    .map(([work, voters]) => ({ item: byWork.get(work), score: voters.size }));
  return [
    workAward('The Golden Reel', 'Highest-rated film with at least two member ratings', shared.filter((entry) => entry.item.type === 'film').map((entry) =>
      ({ ...entry, score: entry.average })).sort((a, b) => b.score - a.score || b.sample - a.sample), (entry) => entry.score.toFixed(2) + ' ★ from ' + entry.sample + ' members'),
    workAward('The Hot Take', 'Biggest gap between members’ ratings', shared.filter((entry) => entry.spread >= 1).map((entry) =>
      ({ ...entry, score: entry.spread })).sort((a, b) => b.score - a.score || b.sample - a.sample), (entry) => entry.spread + ' stars between the highest and lowest ratings'),
    workAward('Universal Acclaim', 'Closest agreement on a title averaging at least four stars', shared.filter((entry) => entry.average >= 4 && entry.spread <= 0.5).map((entry) =>
      ({ ...entry, score: -entry.spread })).sort((a, b) => b.score - a.score || b.sample - a.sample),
    (entry) => entry.sample + ' members rated it within ' + entry.spread + ' stars of each other'),
    workAward('The People’s Champion', 'Title Loved by the most club members', loved.sort((a, b) => b.score - a.score), (entry) => entry.score + ' members marked it as Loved'),
    personAward('screen', 'The Cinema Regular', 'Most films logged as watched in 2026', 'history.films', 'logged'),
    personAward('screen', 'The Box Set Champion', 'Most series logged as watched in 2026', 'history.television', 'logged'),
    personAward('screen', 'The Marathon', 'Most known film runtime in the 2026 logs', 'history.runtime', 'of known runtime'),
    personAward('worlds', 'The Bookworm', 'Most books logged as read in 2026', 'history.books', 'logged'),
    personAward('worlds', 'The High Score', 'Most games logged as played in 2026', 'history.games', 'logged'),
    personAward('worlds', 'The Literary Collector', 'Largest book collection', 'catalogue.books', 'titles'),
    personAward('worlds', 'The Game Archivist', 'Largest game collection', 'catalogue.games', 'titles'),
    personAward('members', 'The Collector’s Crown', 'Largest collection of unique titles', 'catalogue.unique', 'titles'),
    personAward('members', 'The Golden Critic', 'Most unique titles rated', 'rating.count', 'titles'),
    personAward('members', 'The Golden Heart', 'Most titles marked as Loved', 'reaction.love', 'titles'),
    personAward('members', 'Unfinished Business', 'Most titles on included watchlists', 'watchlist.unique', 'titles'),
  ].filter(Boolean);
}

export function buildWrappedModel(payload, viewerId) {
  const { year, members, shelves, libraries, memberships, sources, matches } = payload;
  const profiles = members.map(({ id, name }) => ({ id, display_name: name }));
  const profileById = new Map(profiles.map((profile) => [profile.id, profile]));
  const build = (raw, relevantShelves) => {
    const group = workGroups(raw, matches);
    const reactions = payload.reactions.filter((item) => group.has(item.item_id))
      .map((entry) => ({ ...entry, work: group.get(entry.item_id) }));
    const byWork = grouped(reactions, (entry) => entry.work);
    const peopleFor = (entries, kind) => [...new Set(entries.filter((entry) => entry.kind === kind).map((entry) => entry.user_id))]
      .map((id) => profileById.get(id)).filter(Boolean);
    const items = raw.map((item) => {
      const work = group.get(item.id);
      const entries = byWork.get(work) || [];
      return { ...item, work, likes: peopleFor(entries, 'like'), priorities: peopleFor(entries, 'priority') };
    });
    const people = members.map((person) => personModel(person, items.filter((item) => item.owner_id === person.id),
      relevantShelves.filter((shelf) => shelf.owner_id === person.id), libraries.filter((library) => library.owner_id === person.id),
      memberships, sources, reactions, year));
    return { people, items, reactions };
  };
  const collective = build(payload.items.filter((item) => !item.personal), shelves.filter((shelf) => !shelf.personal));
  const personal = payload.items.some((item) => item.personal) || shelves.some((shelf) => shelf.personal)
    ? build(payload.items, shelves).people.find((person) => person.id === viewerId)
    : collective.people.find((person) => person.id === viewerId);
  const { people, items, reactions } = collective;
  const works = unique(items);
  const byWork = new Map(works.map((item) => [item.work, item]));
  const ownership = grouped(people.flatMap((person) => person.works), (item) => item.work);
  for (const person of people) {
    const exclusive = person.works.filter((item) => ownership.get(item.work)?.length === 1);
    person.metrics.push(metric('catalogue.exclusive', 'Unique to this member in the club', person.hasCatalogue ? exclusive.length : null, exclusive));
  }
  const screen = items.filter((item) => item.type === 'film' || item.type === 'television');
  const publicShelves = new Set(shelves.filter((shelf) => shelf.included && !shelf.personal).map((shelf) => shelf.id));
  const mirroredIds = new Set(memberships.filter((entry) => publicShelves.has(entry.shelf_id)).map((entry) => entry.media_item_id));
  const screenById = new Map(screen.map((item) => [item.id, item]));
  const validPriorities = reactions.filter((reaction) => reaction.kind === 'priority' && screenById.has(reaction.item_id));
  const priorityKeys = new Set(validPriorities.map((reaction) => reaction.work_key || mediaReactionIdentity(screenById.get(reaction.item_id))));
  const candidates = screen.filter((item) => mirroredIds.has(item.id) || item.watchlist_candidate || priorityKeys.has(mediaReactionIdentity(item)))
    .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')) || a.id.localeCompare(b.id));
  const interests = buildPriorityStampInterests(candidates, validPriorities.map((reaction) => ({
    ...reaction, work_key: reaction.work_key || mediaReactionIdentity(screenById.get(reaction.item_id)),
  })));
  const collections = [...new Map(candidates.map((item) => [item.collection_id, { id: item.collection_id, owner_id: item.owner_id }])).values()];
  const { virtualMediaItems, demandByMediaId, watchlistedByMediaId } = buildTopmostWatchlistItems(candidates, collections, interests, profiles, mirroredIds);
  const watchIdentities = buildWatchGroupIdentities(candidates);
  const explicitByIdentity = new Map();
  for (const stamp of interests) {
    const identity = watchIdentities.get(stamp.media_item_id);
    if (!explicitByIdentity.has(identity)) explicitByIdentity.set(identity, new Set());
    explicitByIdentity.get(identity).add(stamp.user_id);
  }
  const topmost = virtualMediaItems.map((item) => {
    const priorities = [...(explicitByIdentity.get(watchIdentities.get(item.id)) || [])]
      .map((id) => profileById.get(id)).filter(Boolean);
    const explicit = priorities.map(({ id, display_name }) => ({ id, name: display_name }));
    const watchlisted = watchlistedByMediaId.get(item.id) || [];
    const virtual = watchlisted.length > 1 ? watchlisted.map(({ id, display_name }) => ({ id, name: display_name })) : [];
    const watchDemand = demandByMediaId.get(item.id) || [];
    return { ...item, priorities, watchlistedBy: watchlisted, watchDemand, explicit, virtual, interest: watchDemand.length };
  });
  const shared = [...grouped(people.flatMap((person) => person.rated), (item) => item.work)]
    .filter(([, ratings]) => ratings.length >= 2).map(([work, ratings]) => ({
      item: byWork.get(work), sample: ratings.length, average: mean(ratings.map((item) => item.star_rating)),
      spread: Math.max(...ratings.map((item) => item.star_rating)) - Math.min(...ratings.map((item) => item.star_rating)),
    })).sort((a, b) => b.sample - a.sample || byTitle(a.item, b.item));
  const comparisons = people.flatMap((first, index) => people.slice(index + 1).map((second) => {
    const byRating = new Map(second.rated.map((item) => [item.work, item.star_rating]));
    const ratedInCommon = first.rated.filter((item) => byRating.has(item.work));
    const score = ratedInCommon.length >= 3
      ? 100 * (1 - mean(ratedInCommon.map((item) => Math.abs(item.star_rating - byRating.get(item.work)))) / 4.5) : null;
    const firstGenres = new Set(first.genres.map((genre) => genre.key));
    const secondGenres = new Set(second.genres.map((genre) => genre.key));
    return {
      first: first.name, second: second.name, sample: ratedInCommon.length, score, ratedInCommon,
      catalogue: countOverlap(mediaKeys(first.works), mediaKeys(second.works)).map((work) => byWork.get(work)),
      watchlist: countOverlap(mediaKeys(first.watchlist), mediaKeys(second.watchlist)).map((work) => byWork.get(work)),
      genreSimilarity: firstGenres.size >= 3 && secondGenres.size >= 3
        ? 100 * countOverlap(firstGenres, secondGenres).length / new Set([...firstGenres, ...secondGenres]).size : null,
    };
  }));
  const viewingPeople = people.filter((person) => person.hasViewing);
  const recordedFilms = viewingPeople.flatMap((person) => person.films);
  const averages = Object.fromEntries(people[0]?.metrics.map(({ id }) => {
    const values = people.map((person) => person.metrics.find((entry) => entry.id === id)?.value).filter(Number.isFinite);
    return [id, { value: mean(values), sample: values.length }];
  }) || []);
  const clubMetrics = [
    metric('club.unique', 'Unique club titles', works.length, works),
    metric('club.records', 'Total catalogue entries', items.length, [], 'records'),
    metric('club.books', 'Unique books across the club', works.filter((item) => item.type === 'book').length, works.filter((item) => item.type === 'book')),
    metric('club.games', 'Unique games across the club', works.filter((item) => item.type === 'game').length, works.filter((item) => item.type === 'game')),
    ...[['history.television', 'club.television', 'Series logged by members'], ['history.books', 'club.read', 'Books logged by members'],
      ['history.games', 'club.played', 'Games logged by members']].map(([id, clubId, label]) => {
      const rows = people.map((person) => person.metrics.find((row) => row.id === id)).filter((row) => row.value != null);
      const titles = rows.flatMap((row) => row.titles);
      return metric(clubId, label, rows.length ? titles.length : null, titles, 'member logs',
        { observed: rows.length, eligible: people.length, label: 'members with logs' });
    }),
    metric('club.viewing', 'Combined recorded film viewings', viewingPeople.length ? recordedFilms.length : null, recordedFilms, 'member viewings', { observed: viewingPeople.length, eligible: people.length, label: 'members with logs' }),
    metric('club.viewing.unique', 'Distinct films in the viewing logs', viewingPeople.length ? unique(recordedFilms).length : null, unique(recordedFilms)),
    metric('club.runtime', 'Combined known film runtime', recordedFilms.some(knownRuntime) ? totalRuntime(recordedFilms) : null, recordedFilms.filter(knownRuntime), 'minutes', { observed: recordedFilms.filter(knownRuntime).length, eligible: recordedFilms.length }),
    metric('club.pooled_rating', 'Pooled personal rating', mean(people.flatMap((person) => person.rated.map((item) => item.star_rating))), [], 'stars', { observed: people.reduce((sum, person) => sum + person.rated.length, 0), label: 'personal ratings' }),
    metric('club.member_rating', 'Average member rating', averages['rating.mean']?.value ?? null, [], 'stars', { observed: averages['rating.mean']?.sample ?? 0, eligible: people.length, label: 'members with ratings' }),
    metric('club.loves', 'Combined Loves', new Set(reactions.filter((item) => item.kind === 'like').map((item) => item.user_id + '/' + item.work)).size, works.filter((work) => reactions.some((entry) => entry.kind === 'like' && entry.work === work.work)), 'member Loves'),
    metric('club.explicit_stamps', 'Combined explicit Priority Stamps', new Set(reactions.filter((item) => item.kind === 'priority').map((item) => item.user_id + '/' + item.work)).size, works.filter((work) => reactions.some((entry) => entry.kind === 'priority' && entry.work === work.work)), 'member stamps'),
    metric('club.watchlist', 'Topmost Watchlist titles', topmost.length, topmost),
    metric('club.watchlist.virtual', 'Virtual Stamps on Topmost', topmost.reduce((sum, item) => sum + item.virtual.length, 0), topmost.filter((item) => item.virtual.length), 'member stamps'),
    metric('club.watchlist.explicit', 'Priority Stamps on Topmost', topmost.reduce((sum, item) => sum + item.explicit.length, 0), topmost.filter((item) => item.explicit.length), 'member stamps'),
    metric('club.watchlist.runtime', 'Known Topmost film runtime', topmost.some(knownRuntime) ? totalRuntime(topmost) : null, topmost.filter(knownRuntime), 'minutes', { observed: topmost.filter(knownRuntime).length, eligible: topmost.filter((item) => item.type === 'film').length }),
  ];
  return {
    schemaVersion: payload.schemaVersion, year, generatedAt: payload.generatedAt, personal, people, works, topmost,
    metrics: clubMetrics, averages, shared, comparisons, awards: awardsFor(people, shared, reactions, byWork),
    types: countGroups(works, (item) => item.type, names), genres: countGroups(works, (item) => item.genres),
    decades: countGroups(works, decade, (value) => value + 's').sort((a, b) => a.key - b.key),
    directors: countGroups(works.filter((item) => item.type === 'film'), (item) => item.director || item.creator),
    authors: countGroups(works.filter((item) => item.type === 'book'), (item) => item.creator),
    platforms: countGroups(works.filter((item) => item.type === 'game'), (item) => item.platforms),
  };
}

export function wrappedValue(value, unit) {
  if (value == null) return 'Unrecorded';
  const number = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 2 }).format(value);
  if (unit === 'release year') return String(value);
  if (unit === 'stars') return number + ' ★';
  if (unit === 'minutes' && value >= 60) return wrappedValue(Math.floor(value / 60)) + ' h' + (value % 60 ? ' ' + wrappedValue(value % 60) + ' min' : '');
  if (unit === 'minutes') return number + ' min';
  return number;
}
