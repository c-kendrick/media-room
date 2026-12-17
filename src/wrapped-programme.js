import { wrappedValue } from './wrapped-model.js';

export const viewMetric = (subject, id) => subject?.metrics.find((entry) => entry.id === id);
const metrics = (subject, ids) => ids.map((id) => viewMetric(subject, id)).filter((row) => row?.value != null);
const titles = (subject, id) => viewMetric(subject, id)?.titles ?? [];
const shelf = (label, items) => ({ label, titles: items });
export const awardEvidence = (award) => award.evidence || (award.name === 'The Marathon'
  ? wrappedValue(award.value, 'minutes') + ' of known runtime' : wrappedValue(award.value) + ' recorded');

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

export function personalScenes(person, year) {
  if (!person) return [{ kind: 'credits', label: 'Your Year', title: 'A seat in the house', copy: 'A personal edition is unavailable for this account. The club’s programme is ready to watch.' }];
  const { name, personality, works, films, books, games, extremes, watchlist, directors } = person;
  const recorded = metrics(person, ['history.films', 'history.television', 'history.runtime']);
  const longest = extremes.find((entry) => entry.label === 'Longest logged film');
  const favourites = [
    shelf('Your five-star films', titles(person, 'rating.five_stars').filter((item) => item.type === 'film')),
    shelf('The films you Loved', titles(person, 'reaction.love').filter((item) => item.type === 'film')),
    shelf('Your curated favourites', titles(person, 'catalogue.favourites')),
    shelf('Your highest personal ratings', [...person.rated].sort((a, b) => b.star_rating - a.star_rating)),
  ].find((entry) => entry.titles.length);
  const beyond = [
    shelf('The reading log', titles(person, 'history.books')),
    shelf('The play log', titles(person, 'history.games')),
  ].filter((entry) => entry.titles.length);
  if (!beyond.some((entry) => entry.label === 'The reading log') && books.length) beyond.push(shelf('From your bookshelves', books));
  if (!beyond.some((entry) => entry.label === 'The play log') && games.length) beyond.push(shelf('From your games library', games));
  const archives = person.history.filter((row) => row.year < year && row.value > 0);
  const priority = titles(person, 'watchlist.priority');
  const exclusives = titles(person, 'catalogue.exclusive');
  const opener = selectArtwork([
    ...person.types.slice(0, 4).flatMap((type) => selectArtwork(type.titles, 2)),
  ], 6);
  return [
    { kind: 'opening', label: 'The Founding Year', title: 'Your year in frames.', edition: name + '’s edition',
      copy: 'The house lights are down, ' + name + '.', artwork: opener, year },
    recorded.some((entry) => entry.value > 0)
      ? { kind: 'count', label: 'The screening room', title: 'A year at the movies.', metrics: recorded,
        collection: shelf('Your ' + year + ' programme', [...films, ...person.television]) }
      : works.length > 0 && { kind: 'count', label: 'The collection', title: 'Worlds worth keeping.', metrics: metrics(person, ['catalogue.unique', 'catalogue.owned', 'catalogue.libraries']),
        collection: shelf('Your collection', works) },
    favourites && { kind: 'filmstrip', label: 'The critics’ corner', title: favourites.label, collection: favourites,
      stars: favourites.label === 'Your five-star films', copy: favourites.label === 'Your five-star films'
        ? 'A standing ovation, in poster form.' : 'The titles you gave an encore.' },
    longest && { kind: 'spotlight', label: longest.label, title: longest.item.title, item: longest.item,
      highlight: wrappedValue(longest.value, longest.unit), copy: longest.value >= 150
        ? 'Your longest screening had room for an intermission.' : 'This one took the longest slot in your recorded programme.',
      collection: shelf('Your longest screenings', [...titles(person, 'history.runtime')].sort((a, b) => b.runtime - a.runtime)) },
    beyond.length > 0 && { kind: 'double', label: 'Beyond the screen', title: books.length && games.length ? 'Pages & playthroughs.'
      : books.length ? 'Off the page.' : 'Press continue.', collections: beyond,
      metrics: metrics(person, ['catalogue.books', 'catalogue.games', 'history.books', 'history.games']) },
    (archives.length >= 2 || (archives.length > 0 && !person.hasViewing)) && {
      kind: 'archives', label: 'The archive', title: 'Before the opening credits.',
      copy: 'Earlier screenings recorded on your annual shelves.', timeline: archives,
    },
    watchlist.length > 0 && { kind: 'ticket', label: 'Coming attractions', title: 'Still on the marquee.',
      copy: priority.length ? 'The Priority Stamps are in. All that’s left is finding a night.' : 'The next screening already has a shortlist.',
      metrics: metrics(person, ['watchlist.unique', 'watchlist.priority', 'watchlist.runtime']),
      collection: priority.length ? shelf('Priority Stamped and watchlisted', priority) : shelf('Your included watchlist', watchlist) },
    { kind: 'credits', label: 'Your end credits', title: personality[0], copy: personality[1] + '.',
      collection: (directors[0]?.value > 1 && shelf(directors[0].label + ' in your viewing logs', directors[0].titles))
        || (exclusives.length > 0 && shelf('Only on your shelves', exclusives)) || null },
  ].filter(Boolean);
}

export function sharedShelves(model) {
  return [
    shelf('Our shared favourites', model.shared.filter((entry) => entry.average >= 4 && entry.spread <= 0.5)
      .sort((a, b) => b.average - a.average || b.sample - a.sample).map((entry) => entry.item)),
    shelf('The titles that divided the room', model.shared.filter((entry) => entry.spread >= 1)
      .sort((a, b) => b.spread - a.spread || b.sample - a.sample).map((entry) => entry.item)),
  ].filter((entry) => entry.titles.length);
}

export function clubScenes(model, clubName) {
  const viewing = metrics(model, ['club.viewing', 'club.viewing.unique', 'club.runtime']);
  const interests = model.topmost.filter((item) => item.interest > 1).sort((a, b) => b.interest - a.interest);
  const knownFilmCount = (person) => viewMetric(person, 'history.films');
  const members = model.people.filter((person) => person.hasViewing).map((person) => ({ ...knownFilmCount(person), label: person.name }));
  const shared = sharedShelves(model);
  return [
    { kind: 'count', label: clubName, title: 'A collection in good company.', metrics: metrics(model, ['club.unique', 'club.records', 'club.loves']),
      collection: shelf('Explore the club’s catalogue', model.works) },
    viewing[0]?.value > 0 && { kind: 'members', label: 'The screening room', title: 'Same room. Different reels.',
      metrics: viewing, members, collection: shelf('The club’s viewing programme', titles(model, 'club.viewing.unique')) },
    shared.length > 0 && { kind: 'double', label: 'The critics’ table', title: 'After the screening.',
      copy: 'Every title here has ratings from at least two members.', collections: shared },
    model.awards.length > 0 && { kind: 'awards', label: 'The Founding Year Awards', title: 'And the award goes to…',
      awards: model.awards.slice(0, 3), collection: shelf('Explore all club awards', []) },
    model.topmost.length > 0 && { kind: 'ticket', label: 'The Topmost Watchlist', title: 'The next ticket is ours.',
      copy: interests.length ? 'These titles already have more than one member in their corner.' : 'A shortlist for the club’s next screening.',
      metrics: metrics(model, ['club.watchlist', 'club.watchlist.virtual', 'club.watchlist.explicit']),
      collection: interests.length ? shelf('The club’s most anticipated titles', interests) : shelf('The Topmost Watchlist', model.topmost) },
    { kind: 'credits', label: 'End credits', title: 'Until the next screening.',
      credits: model.people.map((person) => ({ id: person.id, name: person.name, role: person.personality[0] })) },
  ].filter(Boolean);
}
