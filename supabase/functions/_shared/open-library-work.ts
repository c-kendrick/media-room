const origin = 'https://openlibrary.org';
const headers = { 'User-Agent': "Kit's Media Room/1.0 (https://github.com/c-kendrick/media-room)" };
const workIdPattern = /^[1-9][0-9]{0,19}W$/;

export function isOpenLibraryWorkId(value: unknown): value is string {
  return typeof value === 'string' && workIdPattern.test(value);
}

function parseWorkKey(value: unknown) {
  return typeof value === 'string'
    ? value.trim().match(/^(?:(?:https:\/\/openlibrary\.org)?\/works\/)?OL([1-9][0-9]{0,19}W)\/?$/i)?.[1].toUpperCase()
    : undefined;
}

export function openLibraryWorkId(ids?: Record<string, unknown>) {
  const keys = ids ?? {};
  if ([keys.google_books, keys.google_books_id, keys.open_library_edition]
    .some((value) => value != null && value !== '')) return null;
  const claims = [keys.open_library, keys.openlibrary, keys.open_library_id]
    .filter((value) => value != null && value !== '')
    .map((value) => parseWorkKey(value));
  if (keys.open_library_work != null && keys.open_library_work !== '') {
    claims.unshift(isOpenLibraryWorkId(keys.open_library_work) ? keys.open_library_work : parseWorkKey(keys.open_library_work));
  }
  return claims[0] && claims.every((id) => id === claims[0]) ? claims[0] : null;
}

async function loadJson<T>(path: string): Promise<T | null> {
  const response = await fetch(origin + path, { headers, signal: AbortSignal.timeout(6_000), redirect: 'error' });
  if (response.status === 404 && !path.startsWith('/search.json')) return null;
  if (!response.ok) throw new Error('Open Library is temporarily unavailable. Try again.');
  return await response.json() as T;
}

function coverUrl(id?: number) {
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? `https://covers.openlibrary.org/b/id/${id}-L.jpg?default=false` : null;
}

function bookYear(value?: number) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1000 && value <= 3000 ? value : null;
}

type SearchRow = { key?: string; title?: string; first_publish_year?: number; author_name?: string[]; cover_i?: number };
type Work = {
  key: string;
  title?: string;
  first_publish_date?: string;
  authors?: { author?: { key?: string } }[];
  description?: string | { value?: string };
  covers?: number[];
};
type Author = { key: string; name?: string };

export async function searchOpenLibraryWorks(query: string) {
  const params = new URLSearchParams({
    title: query, limit: '12', fields: 'key,title,first_publish_year,author_name,cover_i',
  });
  const result = await loadJson<{ docs: SearchRow[] }>('/search.json?' + params);
  if (!Array.isArray(result?.docs)) throw new Error('Open Library returned an invalid search response.');
  const matches = result.docs.slice(0, 12).flatMap((row) => {
    const book_work_id = parseWorkKey(row.key);
    const title = row.title?.trim();
    if (!book_work_id || !title) return [];
    return [{
      book_work_id, type: 'book' as const, title, year: bookYear(row.first_publish_year),
      poster_url: coverUrl(row.cover_i), creator: row.author_name?.filter(Boolean).join(', ') || null,
    }];
  });
  return [...new Map(matches.map((match) => [match.book_work_id, match])).values()];
}

export async function getOpenLibraryWork(id: string, { includeAuthors = true } = {}) {
  if (!isOpenLibraryWorkId(id)) return null;
  const key = '/works/OL' + id;
  const work = await loadJson<Work>(key + '.json');
  if (!work) return null;
  if (work.key !== key || !work.title?.trim()) throw new Error('Open Library returned a different work.');

  const authorKeys = [...new Set((work.authors || []).flatMap(({ author }) =>
    author?.key && /^\/authors\/OL[1-9][0-9]{0,19}A$/.test(author.key) ? [author.key] : [],
  ))];
  // Avoid storing a misleading partial author list and bound requests per lookup.
  const authors = includeAuthors && authorKeys.length <= 3
    ? await Promise.all(authorKeys.map(async (authorKey) => {
      const author = await loadJson<Author>(authorKey + '.json');
      return author?.key === authorKey ? author.name?.trim() : null;
    }))
    : [];
  const description = typeof work.description === 'string' ? work.description : work.description?.value;
  const year = bookYear(Number(work.first_publish_date?.match(/\b[1-9][0-9]{3}\b/)?.[0]));
  return {
    book_work_id: id, type: 'book' as const, title: work.title.trim(), year,
    poster_url: coverUrl(work.covers?.find((cover) => Number.isSafeInteger(cover) && cover > 0)),
    details: { year, creator: authors.length && authors.every(Boolean) ? authors.join(', ') : null, description: description?.trim() || null },
  };
}
