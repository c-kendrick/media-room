import { prefersReducedData } from '../poster-observer.js';

const PRELOAD_CONCURRENCY = 8;
const KNOWN_ARTWORK = new Set(['image.tmdb.org', 'covers.openlibrary.org', 'books.google.com', 'books.googleusercontent.com', 'cdn2.steamgriddb.com']);

export function preloadUrl(item, getPosterUrl) {
  if (!item.poster_url) return;
  try {
    const url = new URL(getPosterUrl(item.poster_url), document.baseURI);
    // Custom artwork hosts are contacted only when their posters are shown.
    if (url.origin === location.origin || (url.protocol === 'https:' && KNOWN_ARTWORK.has(url.hostname))) {
      return url.href;
    }
  } catch { /* The normal poster can handle invalid URLs. */ }
}

// Resolve URLs as download slots open. The first eight requests can start
// without parsing the rest of a large library on the navigation thread.
function* posterUrls(pages, getPosterUrl) {
  const visited = new Set();
  const urls = new Set();
  for (const page of pages) {
    // The initial and remembered sets also occur in the full library pass.
    if (!page || visited.has(page)) continue;
    visited.add(page);
    for (const row of page) {
      for (const item of row) {
        const url = preloadUrl(item, getPosterUrl);
        if (!url || urls.has(url)) continue;
        urls.add(url);
        yield url;
      }
    }
  }
}

export function preloadShelfPosters(pages, getPosterUrl) {
  if (prefersReducedData()) return;

  const queue = posterUrls(pages, getPosterUrl);
  const pending = new Set();

  function pump() {
    if (document.hidden) return;
    while (pending.size < PRELOAD_CONCURRENCY) {
      const next = queue.next();
      if (next.done) {
        document.removeEventListener('visibilitychange', pump);
        return;
      }

      const image = new Image();
      image.fetchPriority = 'low';
      image.onload = image.onerror = () => {
        pending.delete(image);
        pump();
      };
      pending.add(image);
      image.src = next.value;
    }
  }

  document.addEventListener('visibilitychange', pump);
  pump();
  return () => {
    document.removeEventListener('visibilitychange', pump);
    queue.return();
    for (const image of pending) {
      image.onload = image.onerror = null;
      image.removeAttribute('src');
    }
    pending.clear();
  };
}
