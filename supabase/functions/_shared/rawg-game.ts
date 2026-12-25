type RawgNamed = { name?: string };
type RawgGame = {
  id: number;
  name?: string;
  released?: string;
  background_image?: string;
  description_raw?: string;
  developers?: RawgNamed[];
  publishers?: RawgNamed[];
  genres?: RawgNamed[];
  platforms?: { platform?: RawgNamed }[];
};

export function isRawgGameId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9][0-9]{0,14}$/.test(value);
}

export function rawgGameId(ids?: Record<string, unknown>) {
  const id = ids?.rawg_game;
  if (!isRawgGameId(id)) return null;
  return [ids?.rawg, ids?.rawg_id].every((claim) => claim == null || claim === '' || String(claim) === id) ? id : null;
}

async function loadRawg<T>(path: string, key: string, params: Record<string, string> = {}): Promise<T | null> {
  const query = new URLSearchParams({ ...params, key });
  const response = await fetch('https://api.rawg.io/api/' + path + '?' + query, {
    signal: AbortSignal.timeout(6_000), redirect: 'error',
  });
  if (response.status === 404 && path !== 'games') return null;
  if (!response.ok) throw new Error('RAWG is temporarily unavailable. Try again.');
  return await response.json() as T;
}

function card(game: RawgGame) {
  const id = String(game.id);
  const title = game.name?.trim();
  if (!Number.isSafeInteger(game.id) || !isRawgGameId(id) || !title) return null;
  const year = Number(game.released?.slice(0, 4));
  return {
    rawg_game_id: id, type: 'game' as const, title,
    year: Number.isInteger(year) && year >= 1000 && year <= 3000 ? year : null,
    poster_url: game.background_image?.startsWith('https://media.rawg.io/') ? game.background_image : null,
    platforms: (game.platforms || []).flatMap(({ platform }) => platform?.name ? [platform.name] : []),
  };
}

export async function searchRawgGames(query: string, key: string) {
  const result = await loadRawg<{ results: RawgGame[] }>('games', key, { search: query, page_size: '8' });
  if (!Array.isArray(result?.results)) throw new Error('RAWG returned an invalid search response.');
  const matches = result.results.slice(0, 8).map(card).filter((match) => match !== null);
  return [...new Map(matches.map((match) => [match.rawg_game_id, match])).values()];
}

export async function getRawgGame(id: string, key: string) {
  if (!isRawgGameId(id)) return null;
  const game = await loadRawg<RawgGame>('games/' + id, key);
  if (!game) return null;
  const match = card(game);
  if (!match || match.rawg_game_id !== id) throw new Error('RAWG returned a different game.');
  return {
    ...match,
    details: {
      year: match.year,
      creator: [...(game.developers || []), ...(game.publishers || [])].map(({ name }) => name).filter(Boolean).join(', ') || null,
      description: game.description_raw || null,
      genres: (game.genres || []).flatMap(({ name }) => name ? [name] : []),
    },
  };
}
