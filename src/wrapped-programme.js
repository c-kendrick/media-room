import { wrappedValue } from './wrapped-model.js';

// These scenes and narratives are part of the archived version 1 programme.
export const viewMetric = (subject, id) => subject?.metrics.find((entry) => entry.id === id);
const metrics = (subject, ids) => ids.map((id) => viewMetric(subject, id)).filter((row) => row?.value != null);
const titles = (subject, id) => viewMetric(subject, id)?.titles ?? [];
const shelf = (label, items) => ({ label, titles: items });
export const awardEvidence = (award) => [award.subtitle, award.evidence].join(' · ');
const positive = (subject, ids) => metrics(subject, ids).filter((row) => row.value > 0);
const shelves = (...entries) => entries.filter((entry) => entry.titles.length);
const groupStat = (row, label) => row?.value > 1 && {
  ...row, id: label, label, display: row.label,
};
const prioritized = (first, rest) => distinctTitles([...first, ...rest]);

export function distinctTitles(items) {
  const grouped = new Map();
  for (const item of items) {
    const key = item.work ?? item.id;
    if (!grouped.has(key) || (!grouped.get(key).poster_url && item.poster_url)) grouped.set(key, item);
  }
  return [...grouped.values()];
}

export function selectArtwork(items, limit) {
  const distinct = [...new Map(items.filter((item) => item.poster_url).map((item) => [item.poster_url, item])).values()];
  const count = Math.min(limit, distinct.length);
  return Array.from({ length: count }, (_, index) => distinct[Math.floor(index * distinct.length / count)]);
}

function personalityScene(person) {
  const [title, reason] = person.personality;
  const leadingGenre = person.filmGenres[0]?.label;
  const leadingAuthor = person.authors[0]?.label;
  const leadingPlatform = person.platforms[0]?.label;
  const readingNote = leadingAuthor
    ? leadingAuthor + ' takes up the most space on your bookshelves.'
    : 'There’s plenty of room in your programme for another chapter.';
  const gamesNote = leadingPlatform
    ? leadingPlatform + ' is the most represented platform in your games collection.'
    : 'Your programme has room for a good side quest.';
  const profiles = {
    'The Cinema Regular': [['history.films', 'history.runtime', 'rating.viewing'], leadingGenre
      ? leadingGenre + ' led your logged screenings. That’s a good place to start when you plan your next double bill.'
      : 'Your viewing log is a programme of its own, with a year’s worth of choices to revisit.'],
    'The Serial Viewer': [['history.television', 'television.loved'], 'Your viewing log kept space for stories that take more than one sitting.'],
    'The Page Turner': [['history.books', 'catalogue.books', 'book.loved'], readingNote],
    'The High-Score Hunter': [['history.games', 'catalogue.games', 'game.loved'], gamesNote],
    'The Game Curator': [['catalogue.games', 'game.owned', 'game.queue'], gamesNote],
    'The Stacks Keeper': [['catalogue.books', 'book.owned', 'book.queue'], readingNote],
    'The Enthusiast': [['reaction.love', 'watchlist.loved'], 'Your hearts leave a trail through the collection, ready for the next time you want a sure thing.'],
    'The Rating Regular': [['rating.count', 'rating.mean', 'rating.five_stars'], 'You’ve left yourself a record of which titles earned a return visit.'],
    'The Genre Scout': [['catalogue.unique'], 'Your shelves span ' + wrappedValue(person.genres.length)
      + (person.genres.length === 1 ? ' recorded genre.' : ' recorded genres.') + ' ' + person.genres[0]?.label + ' is where your collection has the deepest catalogue.'],
  };
  const [ids, commentary] = profiles[title] ?? [['catalogue.unique', 'catalogue.shelves'], 'The first programme is yours to build, one title at a time.'];
  return { kind: 'personality', label: 'Your Wrapped personality', title, metrics: positive(person, ids), commentary,
    copy: title === 'The Founding Member' || title === 'The Genre Scout' ? reason + '.' : 'You earned this billing with ' + reason + '.' };
}

function lowestRatedScene(items) {
  if (!items.length) return null;
  const lowest = items[0].star_rating;
  const highest = items.at(-1).star_rating;
  const title = lowest < 3 ? 'The rough cuts.' : 'The B-side.';
  const joke = lowest >= 4 ? 'Even the B-side gets good reviews.'
    : lowest >= 3 ? 'That’s a respectable floor for a star rating.'
      : highest >= 3.5 ? 'The reviews get kinder as you go.' : 'Some of these may be staying in the vault.';
  return { kind: 'rough-cuts', label: 'Your collection, by rating', title,
    copy: joke + ' ' + (items.length === 1 ? 'Here’s the lowest rating you gave across your collection.'
      : 'These are your lowest personal ratings across your collection.'),
    collection: shelf(items.length === 1 ? 'Lowest-rated title' : 'Lowest-rated titles', items) };
}

export function personalScenes(person, year, shared = []) {
  if (!person) return [{ kind: 'credits', label: 'Your Year', title: 'A seat in the house', copy: 'A personal edition is unavailable for this account. The club’s programme is ready to watch.' }];
  const { name, works, films, books, games, watchlist, directors } = person;
  const recorded = positive(person, ['history.films', 'history.television', 'history.runtime']);
  const screen = works.filter((item) => item.type === 'film' || item.type === 'television');
  const favouriteWorks = new Set(person.rated.filter((item) => item.star_rating >= 4).map((item) => item.work));
  const personalWorks = new Map(works.map((item) => [item.work, item]));
  const sharedFavourites = shared.filter(({ item, average, spread }) => average >= 4 && spread <= .5
    && (favouriteWorks.has(item.work) || person.loves.has(item.work))).map(({ item }) => personalWorks.get(item.work) ?? item);
  const favourites = shelves(
    { ...shelf('Five-star films', titles(person, 'rating.five_stars').filter((item) => item.type === 'film')), filmstrip: true },
    shelf('Titles you Loved', titles(person, 'reaction.love')),
    shelf('Curated favourites', titles(person, 'catalogue.favourites')),
    shelf('Favourites you share with the club', sharedFavourites),
    ...(person.recommendationShelves ?? []),
  );
  const worlds = [
    { activity: films.length + person.television.length, size: screen.length,
      scene: { kind: 'count', label: 'Film & TV', title: films.length ? 'A year at the movies.' : 'On your screen.',
        metrics: recorded.length ? recorded : [{ id: 'screen', label: 'Film & TV titles collected', value: screen.length, titles: screen }],
        notes: [groupStat(directors[0], 'Most-watched director'), groupStat(person.filmGenres[0], 'Most-watched genre')].filter(Boolean),
        collection: recorded.length ? shelf('Your ' + year + ' screenings', [...films, ...person.television]) : shelf('From your Film & TV shelves', screen) } },
    { activity: titles(person, 'history.books').length, size: books.length,
      scene: personalWorld(person, 'book', 'Books', 'Between the covers.', 'history.books', person.authors[0], 'Most collected author') },
    { activity: titles(person, 'history.games').length, size: games.length,
      scene: personalWorld(person, 'game', 'Video games', 'Press continue.', 'history.games', person.platforms[0], 'Most represented platform') },
  ].filter(({ size }) => size > 0).sort((a, b) => b.activity - a.activity || b.size - a.size).map(({ scene }) => scene);
  const archives = person.history.filter((row) => row.year < year && row.value > 0);
  const priority = titles(person, 'watchlist.priority');
  const opener = selectArtwork([
    ...person.types.slice(0, 4).flatMap((type) => selectArtwork(type.titles, 2)),
  ], 6);
  return [
    { kind: 'opening', label: 'The Founding Year', title: 'Your year in frames.', edition: name + '’s edition',
      copy: 'The house lights are down, ' + name + '.', artwork: opener, year },
    ...worlds,
    favourites.length > 0 && { kind: 'double', label: 'Your favourites', title: 'Worth an encore.', collections: favourites },
    lowestRatedScene(person.lowestRated),
    (archives.length >= 2 || (archives.length > 0 && !person.hasViewing)) && {
      kind: 'archives', label: 'The archive', title: 'Before the opening credits.',
      copy: 'Earlier screenings recorded on your annual shelves.', timeline: archives,
      collection: shelf('From the archive', archives.slice().reverse().flatMap((row) => row.titles)),
    },
    watchlist.length > 0 && { kind: 'ticket', label: 'Coming attractions', title: 'Still on the marquee.',
      copy: priority.length ? 'The Priority Stamps are in. All that’s left is finding a night.' : 'The next screening already has a shortlist.',
      metrics: metrics(person, ['watchlist.unique', 'watchlist.priority', 'watchlist.runtime']),
      collection: shelf('Coming up on your watchlist', prioritized(priority, watchlist)) },
    personalityScene(person),
  ].filter(Boolean);
}

function personalWorld(person, type, label, title, historyId, group, groupLabel) {
  const key = type === 'book' ? 'books' : 'games';
  const activity = titles(person, historyId);
  const platformOwnership = type === 'game'
    ? person.metrics.filter((row) => row.id.startsWith('game.owned.') && row.value > 0)
    : [];
  const favourites = distinctTitles([...titles(person, type + '.five_stars'), ...titles(person, type + '.loved')]);
  const collections = shelves(
    shelf(activity.length ? 'Your ' + (type === 'book' ? 'reading log' : 'play log') : 'From your collection', activity.length ? activity : person[key]),
    shelf(type === 'book' ? 'Currently reading' : 'Currently playing', titles(person, type + '.current')),
    shelf('Five-star and Loved titles', favourites),
    shelf('In your queue', titles(person, type + '.queue')),
    ...platformOwnership.map((row) => shelf(row.label, row.titles)),
  );
  return {
    kind: 'world', theme: type, label, title, collections,
    metrics: positive(person, [historyId, 'catalogue.' + key, type + '.owned']),
    copy: platformOwnership.length ? 'A game can appear in more than one platform collection. Games owned counts each title once.' : undefined,
    notes: platformOwnership.length
      ? platformOwnership.map((row) => ({ ...row, display: wrappedValue(row.value) }))
      : [groupStat(group, groupLabel)].filter(Boolean),
  };
}

export function sharedShelves(model) {
  return [
    shelf('Our shared favourites', model.shared.filter((entry) => entry.average >= 4 && entry.spread <= 0.5)
      .sort((a, b) => b.average - a.average || b.sample - a.sample).map((entry) => entry.item)),
    shelf('The titles that divided the room', model.shared.filter((entry) => entry.spread >= 1)
      .sort((a, b) => b.spread - a.spread || b.sample - a.sample).map((entry) => entry.item)),
  ].filter((entry) => entry.titles.length);
}

export function memberContributions(model, id) {
  const eligible = model.people.flatMap((person) => {
    const row = viewMetric(person, id);
    return Number.isFinite(row?.value) ? [{ ...row, memberId: person.id, name: person.name }] : [];
  }).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
  const total = eligible.reduce((sum, row) => sum + row.value, 0);
  const average = model.averages[id]?.value;
  return eligible.map((row) => ({
    ...row, rank: eligible.findIndex(({ value }) => value === row.value) + 1,
    tied: eligible.filter(({ value }) => value === row.value).length > 1,
    share: total ? 100 * row.value / total : 0,
    difference: average > 0 ? 100 * (row.value - average) / average : null,
  }));
}

function contributionScene(model, id, scene) {
  const members = memberContributions(model, id);
  if (members.length < 2 || !members[0].value) return scene.collection.titles.length ? scene : null;
  const visible = members.slice(0, 4);
  const viewer = members.find((row) => row.memberId === model.personal?.id);
  if (viewer && !visible.includes(viewer)) visible[3] = viewer;
  return { ...scene, kind: 'members', members: visible, comparison: members[0].label, comparisonCount: members.length };
}

export const awardGroups = {
  titles: 'Awards · Shared titles',
  screen: 'Awards · Film & TV',
  worlds: 'Awards · Books & games',
  members: 'Awards · Collecting & community',
};
const awardSceneTitles = {
  titles: 'And the award goes to…', screen: 'A hand for the regulars.',
  worlds: 'Beyond the closing credits.', members: 'The people behind the shelves.',
};

export function clubScenes(model, clubName) {
  const viewing = positive(model, ['club.viewing', 'club.television', 'club.runtime']);
  const interests = model.topmost.filter((item) => item.interest > 1).sort((a, b) => b.interest - a.interest);
  const shared = sharedShelves(model);
  const agreement = model.comparisons.filter((row) => row.score != null).sort((a, b) => b.score - a.score || b.sample - a.sample);
  const genreMatches = model.comparisons.filter((row) => row.genreSimilarity != null).sort((a, b) => b.genreSimilarity - a.genreSimilarity);
  const discoveries = [
    ...agreement.slice(0, 1).map((row) => ({ title: 'In sync', row, value: row.score, detail: 'rating agreement across ' + row.sample + ' shared ratings' })),
    ...genreMatches.slice(0, 1).map((row) => ({ title: 'Common ground', row, value: row.genreSimilarity, detail: 'overlap in collected genres' })),
    ...agreement.slice(-1).filter((row) => row.score < agreement[0].score)
      .map((row) => ({ title: 'Different takes', row, value: row.score, detail: 'rating agreement across ' + row.sample + ' shared ratings' })),
  ];
  const community = viewMetric(model, 'club.loves');
  const bookLogs = titles(model, 'club.read');
  const gameLogs = titles(model, 'club.played');
  const clubBooks = titles(model, 'club.books');
  const clubGames = titles(model, 'club.games');
  const catalogueArt = model.types.flatMap(({ titles }) => selectArtwork(titles, 2));
  return [
    { kind: 'count', label: clubName, title: 'A collection in good company.', metrics: metrics(model, ['club.unique', 'club.records', 'club.loves']),
      collection: shelf('From the club’s shelves', prioritized(catalogueArt, model.works)) },
    viewing.length > 0 && contributionScene(model, titles(model, 'club.viewing').length ? 'history.films' : 'history.television',
      { kind: 'count', label: 'Film & TV', title: 'Same room. Different reels.', metrics: viewing,
        collection: shelf('The club’s viewing programme', [...titles(model, 'club.viewing.unique'), ...titles(model, 'club.television')]) }),
    clubBooks.length > 0 && contributionScene(model, bookLogs.length ? 'history.books' : 'catalogue.books',
      { kind: 'count', theme: 'book', label: 'Books', title: 'The club between covers.', metrics: positive(model, ['club.books', 'club.read']),
        collection: bookLogs.length ? shelf('What the club read', bookLogs) : shelf('From the club’s bookshelves', clubBooks) }),
    clubGames.length > 0 && contributionScene(model, gameLogs.length ? 'history.games' : 'catalogue.games',
      { kind: 'count', theme: 'game', label: 'Video games', title: 'Everyone in the game.', metrics: positive(model, ['club.games', 'club.played']),
        collection: gameLogs.length ? shelf('What the club played', gameLogs) : shelf('From the club’s games libraries', clubGames) }),
    shared.length > 0 && { kind: 'double', label: 'The critics’ table', title: 'After the screening.',
      copy: 'Every title here has ratings from at least two members.', collections: shared, discoveries },
    !shared.length && discoveries.length > 0 && { kind: 'double', label: 'The critics’ table', title: 'Different tastes, shared shelves.',
      collections: [], discoveries },
    community.value > 0 && contributionScene(model, 'reaction.love', {
      kind: 'count', label: 'Club favourites', title: 'A little more love.', metrics: [community],
      collection: shelf('Titles the club Loved', community.titles),
    }),
    ...Object.entries(awardGroups).flatMap(([group, label]) => {
      const awards = model.awards.filter((award) => award.group === group);
      return awards.length ? [{ kind: 'awards', label, title: awardSceneTitles[group], awards }] : [];
    }),
    model.topmost.length > 0 && { kind: 'ticket', label: 'The Topmost Watchlist', title: 'The next ticket is ours.',
      copy: interests.length ? 'These titles already have more than one member in their corner.' : 'A shortlist for the club’s next screening.',
      metrics: metrics(model, ['club.watchlist', 'club.watchlist.virtual', 'club.watchlist.explicit']),
      collection: shelf('The club’s most anticipated titles', prioritized(interests, model.topmost)) },
    ...Array.from({ length: Math.max(1, Math.ceil(model.people.length / 8)) }, (_, page) => ({
      kind: 'credits', label: 'End credits', title: 'Until the next screening.',
      credits: model.people.slice(page * 8, (page + 1) * 8)
        .map((person) => ({ id: person.id, name: person.name, role: person.personality[0], detail: person.personality[1] })),
    })),
  ].filter(Boolean);
}
