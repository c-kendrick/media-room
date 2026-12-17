const genres = ['Drama', 'Comedy', 'Mystery', 'Adventure', 'Science Fiction', 'History', 'Animation', 'Fantasy'];
const prefixes = ['Neon', 'The Last', 'Midnight', 'A Map of', 'Thirteen', 'Wild', 'The Glass', 'After the'];
const nouns = ['Signal', 'Observatory', 'Orchard', 'Harbour', 'Moon', 'Archives', 'Receipts', 'Letters', 'City', 'Transmission', 'Garden', 'Cinema'];
const palettes = [
  ['#3a293b', '#f2c681'], ['#203e43', '#f3bc92'], ['#6b3440', '#ffe0ab'],
  ['#384735', '#f5d5a8'], ['#c2784b', '#fff0cc'], ['#34374b', '#e7c1a0'],
];
const sampleMembers = ['Admin', 'Morgan Vale', 'Riley Quill', 'Alex Vesper'].map((name, index) => ({ id: 'sample-member-' + index, name }));

export const SAMPLE_CLUB = Object.freeze({
  id: 'sample-club', name: 'The Fictional Film Society', member_ids: Object.freeze(sampleMembers.map((member) => member.id)),
});
export const SAMPLE_VIEWER_ID = sampleMembers[0].id;

function makePoster(title, colours, random) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 220;
  canvas.height = 330;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const [paper, ink] = colours;
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, 220, 330);
  const wash = ctx.createLinearGradient(18, 0, 200, 327);
  wash.addColorStop(0, '#130e1660');
  wash.addColorStop(.48, '#fff5da0b');
  wash.addColorStop(1, '#140e18aa');
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, 220, 330);
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = 1.2;
  ctx.strokeRect(10, 10, 200, 310);
  const centre = 76 + random() * 57;
  const radius = 31 + random() * 29;
  const motif = Math.floor(random() * 4);
  if (motif === 0) {
    ctx.beginPath();
    ctx.arc(centre, 105, radius, 0, 2 * Math.PI);
    ctx.fill();
    ctx.globalAlpha = .52;
    ctx.beginPath();
    ctx.moveTo(10, 164);
    ctx.lineTo(83, 117);
    ctx.lineTo(136, 160);
    ctx.lineTo(180, 137);
    ctx.lineTo(210, 161);
    ctx.lineTo(210, 192);
    ctx.lineTo(10, 192);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.moveTo(24, 176);
    ctx.lineTo(80, 139);
    ctx.lineTo(138, 185);
    ctx.lineTo(196, 151);
    ctx.stroke();
  } else if (motif === 1) {
    for (let row = 0; row < 5; row += 1) {
      for (let column = 0; column < 6; column += 1) {
        const size = Math.floor(9 + 7 * Math.cos((column - 2.5) * .6 + row * .44 + radius));
        ctx.globalAlpha = .42 + ((column * 3 + row) % 4) * .17;
        ctx.fillRect(37 + column * 27, 55 + row * 28, size, size);
      }
    }
    ctx.globalAlpha = 1;
    ctx.strokeRect(31, 45, 157, 143);
  } else if (motif === 2) {
    for (let arch = 0; arch < 3; arch += 1) {
      ctx.beginPath();
      const x = 50 + arch * 59;
      const archY = 90 + arch * 13;
      ctx.globalAlpha = 1 - arch * .21;
      ctx.moveTo(x - 22, 172);
      ctx.lineTo(x - 22, archY);
      ctx.arc(x, archY, 22, Math.PI, 0);
      ctx.lineTo(x + 22, 172);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  } else {
    for (let ring = 0; ring < 7; ring += 1) {
      ctx.beginPath();
      ctx.ellipse(108, 121, 15 + 11 * ring, 7 + 5 * ring, -Math.PI / 4, 0, 2 * Math.PI);
      ctx.globalAlpha = 1 - ring * .115;
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  ctx.fillRect(24, 194, 172, 1);
  ctx.fillRect(24, 237, 32, 1);
  ctx.font = '25px Georgia';
  ctx.fillText(title, 24, 270, 172);
  ctx.font = '9px system-ui';
  ctx.fillText('FICTIONAL FILM SOCIETY', 24, 295, 172);
  return canvas.toDataURL('image/webp', .78);
}

export function sampleWrapped(random = Math.random) {
  const year = 2026;
  const integer = (low, high) => low + Math.floor(random() * (high - low + 1));
  const creators = ['Imani Bell', 'Tess Rowan', 'Ari Flint', 'Noor Wren'];
  const titlePool = prefixes.flatMap((prefix) => nouns.map((noun) => prefix + ' ' + noun));
  // Draw without replacement so the fiction never creates accidental title aliases.
  for (let index = titlePool.length - 1; index > 0; index -= 1) {
    const other = integer(0, index);
    [titlePool[index], titlePool[other]] = [titlePool[other], titlePool[index]];
  }
  const works = titlePool.slice(0, 46).map((title, index) => {
    const type = index < 25 ? 'film' : index < 30 ? 'television' : index < 38 ? 'book' : 'game';
    return {
      title, type, year: integer(1948, year), runtime: type === 'film' ? integer(78, 171) : null,
      genres: [genres[index % genres.length], genres[(index + 3) % genres.length]],
      platforms: type === 'game' ? [['PC'], ['Switch'], ['PlayStation']][index % 3] : [],
      creator: creators[index % creators.length], director: type === 'film' ? creators[index % creators.length] : null,
      format: ['Digital', 'Physical'][index % 2], poster_url: makePoster(title, palettes[index % palettes.length], random),
    };
  });
  const items = [];
  const libraries = [];
  const shelves = [];
  const memberships = [];
  const sources = [];
  const matches = [];
  const reactions = [];
  const idsByTitle = new Map();
  const unassigned = new Set([3]);
  const modes = {
    film: [['Watchlist', 'queue', 0], ['2026 viewing', 'watched', 2026], ['2025 viewing', 'watched', 2025], ['2024 viewing', 'watched', 2024],
      ['Repertory picks', 'favourites', 0], ['Recommendations from the club', 'recommendations', 0]],
    book: [['Reading plans', 'queue', 0], ['Read this year', 'read', 2026], ['Reading now', 'current', 0]],
    game: [['Play next', 'queue', 0], ['Played this year', 'played', 2026], ['Currently playing', 'current', 0],
      ['My Switch collection', 'ownership_switch', 0], ['My PC collection', 'ownership_pc', 0]],
  };
  const makeShelf = (owner, library, name, classification, historyYear) => {
    const id = 'sample-shelf-' + shelves.length;
    shelves.push({ id, name, owner_id: owner, library_id: library, included: name === 'Watchlist' });
    sources.push({ shelf_id: id, classification, history_year: historyYear });
    return id;
  };
  sampleMembers.forEach((person, memberIndex) => {
    const locations = {};
    for (const category of ['film', 'book', 'game']) {
      const id = person.id + '-' + category;
      libraries.push({ id, owner_id: person.id, name: { film: 'Film & TV', book: 'Books', game: 'Video Games' }[category] });
      locations[category] = modes[category].map(([name, kind, shelfYear]) =>
        unassigned.has(memberIndex) && kind === 'watched' ? null : makeShelf(person.id, id, name, kind, shelfYear));
    }
    works.forEach((work, index) => {
      if (index > 6 && random() < .25 + memberIndex * .08) return;
      const category = work.type === 'television' ? 'film' : work.type;
      const id = person.id + '-work-' + index;
      const item = {
        ...work, id, owner_id: person.id, collection_id: person.id, library_id: person.id + '-' + category,
        owned: random() > .55, star_rating: random() < .18 ? null : integer(1, 10) / 2,
        logged_on: index % 3 === 0 ? year + '-' + String(integer(1, 12)).padStart(2, '0') + '-' + String(integer(1, 24)).padStart(2, '0') : null,
        created_at: year + '-06-20T00:00:00Z',
      };
      items.push(item);
      for (const other of idsByTitle.get(index) || []) matches.push([other, id, 2]);
      idsByTitle.set(index, [...(idsByTitle.get(index) || []), id]);
      const place = (shelf) => { if (shelf) memberships.push({ shelf_id: shelf, media_item_id: id }); };
      if (random() > .55 || index < 3) place(locations[category][0]);
      if (index % 2 === 0 || random() > .5) place(locations[category][1]);
      if (category === 'film' && work.type === 'film' && index >= 10 && random() > .5) place(locations[category][integer(2, 3)]);
      if (category === 'film' && index % 7 === 0) place(locations.film[4]);
      if (category === 'film' && index % 8 === 0) place(locations.film[5]);
      if (category !== 'film' && index % 4 === 0) place(locations[category][2]);
      if (category === 'game' && work.platforms.includes('Switch')) place(locations.game[3]);
      if (category === 'game' && work.platforms.includes('PC')) place(locations.game[4]);
      if (random() > .67 || index === 0) reactions.push({ user_id: person.id, kind: 'like', item_id: id });
      if (category === 'film' && (random() > .79 || index === 1)) {
        reactions.push({ user_id: person.id, kind: 'priority', item_id: id });
      }
    });
  });
  return { schemaVersion: 1, year, generatedAt: new Date().toISOString(), members: sampleMembers, items,
    libraries, shelves, memberships, sources, matches, reactions };
}
