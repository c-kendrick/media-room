import { prefersReducedData } from '../poster-observer.js';

const PRELOAD_CONCURRENCY = 8;
const SCAN_BATCH = 32;
const WARM_MS = 60_000;
const MAX_WARM_URLS = 2048;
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

export function preloadShelfPosters(pages, getPosterUrl, preferredPages, warmed) {
  if (prefersReducedData()) return;

  const visited = new Set();
  const urls = new Set();
  const pending = new Set();
  let probe;
  let reuse = false;
  let paused = false;
  let channel;
  let scanned;
  let since;
  let closed = false;
  let priority;
  let preferred;

  function* posterUrls(source) {
    for (const page of source) {
      if (!page || visited.has(page)) {
        if (++scanned > SCAN_BATCH) yield null;
        continue;
      }
      for (const row of page) {
        for (const item of row) {
          // Missing, duplicate, private or warm artwork can otherwise make a
          // single next() synchronously inspect the whole remaining library.
          if (++scanned > SCAN_BATCH) yield null;
          const url = preloadUrl(item, getPosterUrl);
          if (!url || urls.has(url)) continue;
          urls.add(url);
          if (reuse && warmed?.get(url) >= since) continue;
          yield url;
        }
      }
      // Interrupted priority passes must leave the remaining posters eligible.
      visited.add(page);
    }
  }

  const queue = posterUrls(pages);

  // The current and two adjacent sets can be resident even after other
  // artwork is evicted. Sample in normal order beyond those sets. Allow a
  // full frame interval even when the first callback fires immediately.
  // Never stall the queue or apply these hints to visible images.
  function checkCache() {
    const batch = [...pending];
    probe = requestAnimationFrame(() => {
      probe = requestAnimationFrame(() => {
        reuse = batch.every(image => image.complete && image.naturalWidth > 0);
      });
    });
  }

  // A task boundary lets input run between long stretches of skipped
  // artwork. Reuse one channel per pass to avoid nested timer delays.
  function yieldToInput() {
    paused = true;
    if (!channel) {
      channel = new MessageChannel();
      channel.port1.onmessage = () => {
        paused = false;
        pump();
      };
    }
    channel.port2.postMessage(null);
  }

  function pump() {
    if (closed || paused || document.hidden) return;
    scanned = 0;
    since = performance.now() - WARM_MS;
    while (pending.size < PRELOAD_CONCURRENCY) {
      // Change the order of future slots only. Both iterators share the
      // same URL and completed-page sets.
      const current = preferredPages?.();
      if (preferred !== current) {
        preferred = current;
        priority = current && posterUrls(current);
      }
      let next = priority?.next();
      if (!next || next.done) next = queue.next();
      if (next.done) {
        if (!pending.size) close();
        return;
      }
      if (!next.value) {
        yieldToInput();
        return;
      }

      const url = next.value;
      const image = new Image();
      image.fetchPriority = 'low';
      image.onload = image.onerror = (event) => {
        if (!pending.delete(image)) return;
        image.onload = image.onerror = null;
        if (event?.type === 'load' && warmed) {
          warmed.set(url, performance.now());
          if (warmed.size > MAX_WARM_URLS) warmed.delete(warmed.keys().next().value);
        }
        pump();
      };
      pending.add(image);
      // A failed or cancelled recheck must invalidate the previous success.
      if (probe == null && visited.size >= 3 && warmed?.get(url) >= since) checkCache();
      warmed?.delete(url);
      image.src = url;
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('visibilitychange', pump);
    channel?.port1.close();
    channel?.port2.close();
    if (probe != null) cancelAnimationFrame(probe);
    priority?.return();
    queue.return();
    for (const image of pending) {
      image.onload = image.onerror = null;
      // Removing src can keep a detached fallback subtree alive in Chromium.
      // Leave the empty attribute in place when abandoning a download.
      image.src = '';
    }
    pending.clear();
    visited.clear();
    urls.clear();
  }

  document.addEventListener('visibilitychange', pump);
  pump();
  return close;
}
