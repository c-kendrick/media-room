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
function* posterUrls(pages, getPosterUrl, visited, urls) {
  for (const page of pages) {
    // The initial and remembered sets also occur in the full library pass.
    if (!page || visited.has(page)) continue;
    for (const row of page) {
      for (const item of row) {
        const url = preloadUrl(item, getPosterUrl);
        if (!url || urls.has(url)) continue;
        urls.add(url);
        yield url;
      }
    }
    // An interrupted priority pass must leave its remaining posters eligible.
    visited.add(page);
  }
}

export function preloadShelfPosters(pages, getPosterUrl, preferredPages) {
  if (prefersReducedData()) return;

  const visited = new Set();
  const urls = new Set();
  const queue = posterUrls(pages, getPosterUrl, visited, urls);
  let priority;
  let preferred;
  const pending = new Set();

  function pump() {
    if (document.hidden) return;
    while (pending.size < PRELOAD_CONCURRENCY) {
      // Change the order of future slots only. In-flight downloads continue
      // and both iterators share the same URL and completed-page sets.
      const current = preferredPages?.();
      if (preferred !== current) {
        preferred = current;
        priority = current && posterUrls(current, getPosterUrl, visited, urls);
      }
      let next = priority?.next();
      if (!next || next.done) next = queue.next();
      if (next.done) {
        document.removeEventListener('visibilitychange', pump);
        return;
      }

      const image = new Image();
      image.fetchPriority = 'low';
      image.onload = image.onerror = () => {
        if (!pending.delete(image)) return;
        image.onload = image.onerror = null;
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
    priority?.return();
    queue.return();
    for (const image of pending) {
      image.onload = image.onerror = null;
      // Removing src can keep a detached fallback subtree alive in Chromium.
      // Leave the empty attribute in place when abandoning a download.
      image.src = '';
    }
    pending.clear();
  };
}
