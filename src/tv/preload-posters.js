import { prefersReducedData } from '../poster-observer.js';

const PRELOAD_CONCURRENCY = 8;
const KNOWN_ARTWORK = new Set(['image.tmdb.org', 'covers.openlibrary.org', 'books.google.com', 'books.googleusercontent.com', 'cdn2.steamgriddb.com']);

export function preloadShelfPosters(pages, getPosterUrl) {
  if (prefersReducedData()) return;

  const urls = new Set();
  for (const page of pages) {
    if (!page) continue;
    for (const row of page) {
      for (const item of row) {
        if (!item.poster_url) continue;
        try {
          const url = new URL(getPosterUrl(item.poster_url), document.baseURI);
          // Custom artwork hosts are contacted only when their posters are shown.
          if (url.origin === location.origin || (url.protocol === 'https:' && KNOWN_ARTWORK.has(url.hostname))) {
            urls.add(url.href);
          }
        } catch { /* The normal poster can handle invalid URLs. */ }
      }
    }
  }
  if (!urls.size) return;

  const queue = urls.values();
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
    for (const image of pending) {
      image.onload = image.onerror = null;
      image.removeAttribute('src');
    }
    pending.clear();
  };
}
