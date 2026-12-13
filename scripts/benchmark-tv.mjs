// node scripts/benchmark-tv.mjs dist <Chrome executable> 6 [shelves|opening|lifecycle|history|lists|filters|paint|turns|confirm|boundary|typing|search|stress|dwell|reduced|preload|preview|cached|short|focus|pacing|pacing-short|web]
// TV_SHELVES sets the shelf count for lists (default 240), cached and history (default 24). Minimum 24.
// Set TV_TRACE=1 for a separate search profile. Tracing affects the measured timings.
// Only the temporary loopback server supplies data and artwork.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [dist = 'dist', chrome = process.env.CHROME_PATH, cpu = '6', mode = 'shelves'] = process.argv.slice(2);
if (!chrome) throw new Error('Pass the build directory, Chrome executable and CPU throttle multiplier.');
assert(['shelves', 'opening', 'lifecycle', 'history', 'lists', 'filters', 'paint', 'turns', 'confirm', 'boundary', 'typing', 'search', 'stress', 'dwell', 'reduced', 'preload', 'preview', 'cached', 'short', 'focus', 'pacing', 'pacing-short', 'web'].includes(mode), 'Unknown scenario');
assert(Number.isFinite(Number(cpu)) && Number(cpu) >= 1, 'Expected a CPU multiplier of at least 1');
const profile = await mkdtemp(path.join(os.tmpdir(), 'media-room-tv-'));
const shelfCount = ['lists', 'cached', 'history'].includes(mode)
  ? Number(process.env.TV_SHELVES || (mode === 'lists' ? 240 : 24)) : 24;
assert(Number.isInteger(shelfCount) && shelfCount >= 24);
const shelves = Array.from({ length: shelfCount }, (_, s) => ({
  shelf_id: 's' + s,
  name: 'Shelf ' + s,
  section: 'screen',
  position: s,
}));
const previewSizes = [7, 21, 7, 7, 7, 0, 0, 7];
const shortShelves = mode === 'short' || mode === 'pacing-short';
const firstSetSize = shortShelves ? 7 : 14;
const media = shelves.flatMap(({ shelf_id }, s) =>
  Array.from({ length: s >= 24 ? 1 : mode === 'preview' ? previewSizes[s] || 0 : shortShelves ? 7 : 42 }, (_, i) => ({
    item_id: s + '-' + i,
    title: 'Film ' + s + ' / ' + i,
    type: 'film',
    year: 2000 + (i % 25),
    format: 'DVD',
    star_rating: i % 6,
    lists: [shelf_id],
    list_positions: { [shelf_id]: i },
    poster_url: '/art/' + s + '-' + i + '.jpg',
  })),
);
const onDemandShelves = ['book', 'game'].flatMap((section) => [0, 1].map((index) => ({
  shelf_id: section + index,
  name: section + ' shelf ' + index,
  section,
  position: index,
})));
const onDemandMedia = onDemandShelves.flatMap(({ shelf_id, section }) =>
  Array.from({ length: 28 }, (_, index) => ({
    item_id: shelf_id + '-' + index,
    title: shelf_id + ' / ' + index,
    type: section,
    lists: [shelf_id],
    list_positions: { [shelf_id]: index },
    poster_url: '/art/' + shelf_id + '-' + index + '.jpg',
  })),
);
// Optional constrained-link runs. Set TV_MBIT for mixed-size JPEGs and
// TV_ROUTE=down, up or holds with shelves to follow a remote-control route.
const route = process.env.TV_ROUTE;
const mbps = Number(process.env.TV_MBIT || 0);
if (route) assert(mode === 'shelves' && ['up', 'down', 'holds'].includes(route));
if (process.env.TV_MBIT) assert(Number.isFinite(mbps) && mbps > 0);
const variants = [];
let documentRequests = 0;
let artwork,
  imageRequests = 0;
const requested = [];
const served = new Set();
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/tv/') documentRequests++;
    if (url.pathname === '/media-data.json') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(['preload', 'opening', 'lifecycle'].includes(mode)
        ? { media: [...media, ...onDemandMedia], mediaShelves: [...shelves, ...onDemandShelves] }
        : { media, mediaShelves: shelves }));
    } else if (url.pathname.startsWith('/art/')) {
      imageRequests++;
      requested.push(url.pathname);
      if (mode === 'opening' && url.pathname === '/art/2-0.jpg') {
        res.writeHead(404);
        res.end();
        return;
      }
      const slow = (mode === 'focus' && url.pathname.startsWith('/art/1-'))
        || (['boundary', 'confirm'].includes(mode) && /^\/art\/0-(1[4-9]|[23]\d|4[01])\.jpg$/.test(url.pathname));
      await delay(slow ? 600 : 100);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=3600' });
      const [shelf, item] = mbps ? url.pathname.match(/\d+/g).map(Number) : [0, 0];
      res.end(variants[(3 * shelf + item) % variants.length]);
      served.add(url.pathname);
    } else {
      const file = path.resolve(
        dist,
        '.' + decodeURIComponent(url.pathname) + (url.pathname.endsWith('/') ? 'index.html' : ''),
      );
      if (!file.startsWith(path.resolve(dist) + path.sep)) throw new Error('Invalid path');
      const bytes = await readFile(file);
      const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };
      res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
      res.end(bytes);
    }
  } catch {
    res.writeHead(404);
    res.end();
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const browser = spawn(
  chrome,
  [
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-extensions',
    '--remote-debugging-port=0',
    '--user-data-dir=' + profile,
    'about:blank',
  ],
  { windowsHide: true, stdio: 'ignore' },
);
let socket;
async function until(check, description, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(30);
  }
  throw new Error('Timed out waiting for ' + description);
}
try {
  const port = await until(async () => {
    if (browser.exitCode !== null) throw new Error('Chrome exited with ' + browser.exitCode);
    return (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split(/\r?\n/)[0];
  }, 'isolated browser');
  const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  socket = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  let id = 0;
  const waiting = new Map();
  socket.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (!waiting.has(msg.id)) return;
    const { resolve, reject } = waiting.get(msg.id);
    waiting.delete(msg.id);
    if (msg.error) reject(Error(msg.error.message));
    else resolve(msg.result);
  };
  function call(method, params = {}) {
    const seq = ++id;
    return new Promise((resolve, reject) => {
      waiting.set(seq, { resolve, reject });
      socket.send(JSON.stringify({ method, params, id: seq }));
    });
  }
  const evaluate = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  // A reproducible textured 342 x 513 JPEG, a distinct cache key per title.
  for (const noise of mbps ? [0, 24, 70, 125] : [0]) {
    variants.push(Buffer.from(await evaluate(`(() => {
      const c = document.createElement('canvas'); c.width = 342; c.height = 513;
      const ctx = c.getContext('2d'), im = ctx.createImageData(342,513);
      let seed = 19;
      const noise = ${noise};
      for (let i = 0; i < im.data.length; i += 4) {
        seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
        const rgb = [seed >>> 24, seed >>> 16 & 255, seed >>> 8 & 255];
        const base = 65 + ((i / 4) % 342) / 3;
        im.data.set(rgb.map(v => noise ? base + v * noise / 256 : v), i);
        im.data[i + 3] = 255;
      }
      ctx.putImageData(im, 0, 0);
      return c.toDataURL('image/jpeg', .8).split(',')[1];
    })()`), 'base64'));
  }
  artwork = variants[0];
  await call('Network.enable');
  if (mbps) {
    await call('Network.emulateNetworkConditions', {
      offline: false, latency: 60, downloadThroughput: mbps * 125000, uploadThroughput: 250000, connectionType: 'wifi',
    });
  }
  await call('Network.setBlockedURLs', { urls: ['https://*'] });
  await call('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await call('Emulation.setCPUThrottlingRate', { rate: Number(cpu) });
  await call('Page.enable');
  if (['reduced', 'history', 'focus', 'confirm', 'boundary', 'lists', 'filters'].includes(mode)) {
    await call('Page.addScriptToEvaluateOnNewDocument', {
      source: "Object.defineProperty(navigator, 'connection', {value:{saveData:true}})",
    });
  }
  await call('Performance.enable');
  const metrics = async () =>
    Object.fromEntries(
      (await call('Performance.getMetrics')).metrics
        .filter((m) =>
          [
            'LayoutDuration',
            'RecalcStyleDuration',
            'ScriptDuration',
            'TaskDuration',
            'JSHeapUsedSize',
            'Nodes',
            'LayoutCount',
          ].includes(m.name),
        )
        .map((m) => [m.name, m.value]),
    );
  const active = 'document.activeElement.dataset.tvFocus';
  const title = 'document.querySelector("#tv-shelf-title")?.textContent';
  const images = '[...document.querySelectorAll(".tv-shelf-body > .tv-poster-grid:not([hidden]) img")]';
  const ready = images + '.length === ' + firstSetSize + ' && ' + images + '.every(i => i.complete && i.naturalWidth && (!i.matches(".tv-shelf-artwork") || i.dataset.tvArtwork === "ready"))';
  // Each sample starts at the actual DOM event. rAF samples are pre-paint opportunities.
  await call('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.tvRuns = []; window.keyRuns = [];
    let keyStart, previous;
    window.addEventListener('keydown', e => {
      if (!e.key.startsWith('Arrow')) return;
      keyStart = performance.now(); previous = document.activeElement;
    },true);
    window.addEventListener('keydown', e => {
      if (!e.key.startsWith('Arrow')) return;
      const start = keyStart, handler = performance.now()-start, changed = previous !== document.activeElement;
      const target = ${mode === 'opening' || mode === 'history'} ? document.activeElement.dataset.tvFocus : undefined;
      previous = null; // A key sample must not retain a detached search grid.
      requestAnimationFrame(() => {
        const sample = {handler, frame:performance.now()-start,changed,target};
        keyRuns.push(sample);
        requestAnimationFrame(() => sample.secondFrame = performance.now()-start);
      });
    });
    window.addEventListener('keyup',e => {
      // Synthetic pacing bursts have their own observer for the final shelf.
      if (!e.isTrusted || !['ArrowUp','ArrowDown'].includes(e.key) || !document.activeElement.matches('.tv-shelf-link')) return;
      const start = performance.now(), name = document.activeElement.textContent;
      window.lastRelease = start;
      let commit, available;
      function sample(){
        if (${title} === name){
          if (commit === undefined) {
            commit = performance.now() - start;
            if (${Boolean(route)}) available = ${images}.filter(i => i.dataset.tvArtwork === 'ready').length;
          }
          if (${ready}){
            tvRuns.push({name,start,commit,available,ready:performance.now()-start}); return;
          }
        }
        if(performance.now()-start < 10000) requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    },true);`,
  });
  async function selectLibrary(section, heading) {
    await evaluate('document.querySelector(".tv-library").click()');
    await evaluate(`document.querySelector('[data-tv-focus="panel:library:static-${section}"]').click()`);
    await until(() => evaluate(`${title} === ${JSON.stringify(heading)} && ${ready}`), heading);
  }
  if (mode === 'web') {
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ]) {
      await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 });
      await call('Page.navigate', { url: base + '/' });
      await until(() => evaluate('document.querySelectorAll(".media-card-open").length > 0'), 'web edition');
      const state = await evaluate(
        `({width:innerWidth, scroll:document.documentElement.scrollWidth, tv:!!document.querySelector('.tv-room')})`,
      );
      assert(!state.tv && state.scroll <= state.width + 1);
      await evaluate('document.querySelector(".media-card-open").click()');
      await until(() => evaluate('!!document.querySelector(".media-drawer")'), 'web drawer');
      console.log(JSON.stringify(state));
    }
  } else if (mode === 'preview') {
    await call('Page.addScriptToEvaluateOnNewDocument', {
      // Clear the old viewport's shelf position after its pagehide save.
      source: `if (location.origin === ${JSON.stringify(base)}) localStorage.clear();`,
    });
    for (const [width, height] of [[1920, 1080], [390, 844]]) {
      await call('Page.navigate', { url: 'about:blank' });
      await call('Network.clearBrowserCache');
      await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 });
      served.clear();
      await call('Page.navigate', { url: base + '/tv/' });
      const lower = '.tv-lower-shelves:not([hidden]) .tv-lower-shelf:not([hidden])';
      const lowerImages = `[...document.querySelectorAll('${lower}:first-child img')]`;
      await until(() => evaluate(`${title} === 'Shelf 0'
        && ${lowerImages}.length === 14 && ${lowerImages}.every(i => i.dataset.tvArtwork === 'ready')`), 'opening shelf and preview');
      assert.equal(await evaluate(`document.querySelector('${lower} h2').textContent`), 'Shelf 1');

      await evaluate('document.querySelectorAll(".tv-shelf-link")[1].click()');
      await until(() => evaluate(`${title} === 'Shelf 1' && ${ready}`), 'two-row shelf');
      assert.equal(await evaluate(`document.querySelector('${lower}') === null`), true);
      const footerTop = 'document.querySelector(".tv-set-control").getBoundingClientRect().top';
      const controlTop = await evaluate(footerTop);
      await evaluate('document.querySelector(".tv-set-control").click()');
      await until(() => evaluate(`${images}.length === 7 && ${images}[0].src.endsWith('/1-14.jpg')`), 'hanging final row');
      assert.equal(await evaluate('document.querySelector(".tv-shelf-body").dataset.twoRows'), 'true');
      assert.equal(await evaluate(`${images}[0].closest('.tv-poster-grid').dataset.rows`), '2');
      assert.equal(await evaluate(`document.querySelector('${lower}') === null`), true);
      assert(Math.abs(await evaluate(footerTop) - controlTop) <= 1);

      // On the first frame of the incoming one-row shelf, its first lower preview is ready too.
      const firstFrame = await evaluate(`(async () => {
        document.querySelectorAll('.tv-shelf-link')[2].click();
        for (let frame = 0; frame < 180; frame++) {
          await new Promise(requestAnimationFrame);
          if (${title} !== 'Shelf 2') continue;
          const posters = ${lowerImages};
          return { name: document.querySelector('${lower} h2')?.textContent,
            count: posters.filter(image => image.dataset.tvArtwork === 'ready').length };
        }
        throw new Error('One-row shelf did not become visible');
      })()`);
      assert.deepEqual(firstFrame, { name: 'Shelf 3', count: 7 });
      // Empty headings leave room for a populated preview further down.
      await until(() => served.has('/art/7-6.jpg'), 'mixed shelf preload');
      const mixed = await evaluate(`(async () => {
        document.querySelectorAll('.tv-shelf-link')[4].click();
        for (let frame = 0; frame < 180; frame++) {
          await new Promise(requestAnimationFrame);
          if (${title} !== 'Shelf 4') continue;
          const previews = document.querySelectorAll('${lower}');
          const posters = previews[2]?.querySelectorAll('img') || [];
          return { name: previews[2]?.querySelector('h2').textContent,
            ready: [...posters].filter(image => image.dataset.tvArtwork === 'ready').length };
        }
        throw new Error('Mixed preview did not become visible');
      })()`);
      assert.deepEqual(mixed, { name: 'Shelf 7', ready: 7 });
      console.log(JSON.stringify({ width, height, firstFrame, mixed, finalSetKeepsTwoRowLayout: true }));
    }
  } else if (mode === 'cached' || mode === 'short') {
    await call('Page.navigate', { url: base + '/tv/' });
    await until(() => evaluate(ready), 'initial shelf');
    await until(() => served.size === media.length, 'background preload', 60000);
    const requestCount = imageRequests;
    const inspectSwitch = async (index) => evaluate(`(async () => {
      const target = document.querySelectorAll('.tv-shelf-link')[${index}];
      const start = performance.now();
      target.click();
      for (let frame = 0; frame < 180; frame++) {
        await new Promise(requestAnimationFrame);
        if (${title} !== target.textContent || !(${ready})) continue;
        const readyMs = performance.now() - start;
        if (document.querySelectorAll('.tv-shelf-link[aria-current]').length !== 1
          || target.getAttribute('aria-current') !== 'true') throw new Error('Wrong current shelf');
        await new Promise(requestAnimationFrame);
        return {readyMs, nextFrameMs:performance.now()-start, focused:document.activeElement === target};
      }
      throw new Error('Shelf did not become ready');
    })()`);
    for (const index of [1, 2]) await inspectSwitch(index);
    const phases = {};
    for (const [phase, indices] of [
      ['retained', [1, 0, 2, 1, 0, 2, 1, 0, 2, 1, 0, 2]],
      ['evicted', [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]],
    ]) {
      const start = await metrics();
      const samples = [];
      for (const index of indices) {
        const sample = await inspectSwitch(index);
        assert(sample.focused, 'Shelf rail focus should follow the selected shelf');
        samples.push(sample);
      }
      const end = await metrics();
      phases[phase] = { samples, work: Object.fromEntries(Object.keys(end).map(key => [key, end[key] - start[key]])) };
    }
    assert.equal(imageRequests, requestCount, 'Cached navigation should not request additional artwork');
    const preview = await evaluate(`(() => {
      const region = document.querySelector('.tv-lower-shelves:not([hidden])');
      if (!region) return null;
      const bounds = region.getBoundingClientRect();
      return { elements:document.getElementsByTagName('*').length,
        height: bounds.height, width:bounds.width,
        mounted:document.querySelectorAll('.tv-lower-shelf').length,
        rows:[...region.children].map(node => node.getBoundingClientRect().top - bounds.top),
        visible:[...region.children].filter(node => node.getBoundingClientRect().top < bounds.bottom)
          .map(node => node.querySelector('h2').textContent) };
    })()`);
    if (mode === 'short') assert.equal(preview.visible[0], 'Shelf 15');
    console.log(JSON.stringify({cpu:Number(cpu), shelfCount, requestCount, phases, preview}, null, 2));
  } else if (mode === 'lifecycle') {
    // Track only detached preload Images. Never retain the objects under test.
    await call('Page.addScriptToEvaluateOnNewDocument', { source: `
      window.preloads = [];
      window.Image = new Proxy(Image, {
        construct(target, args) {
          const image = Reflect.construct(target, args);
          preloads.push(new WeakRef(image));
          return image;
        }
      });
    ` });
    await call('Page.navigate', { url: base + '/tv/' });
    await until(() => evaluate(ready), 'initial shelf');
    for (let i = 0; i < 6; i++) {
      await selectLibrary('book', 'book shelf 0');
      await selectLibrary('game', 'game shelf 0');
      await selectLibrary('screen', 'Shelf 0');
      assert(await evaluate(`${images}[0].src.endsWith('/0-0.jpg')`));
    }
    await selectLibrary('book', 'book shelf 0');
    await delay(1500);
    await call('HeapProfiler.collectGarbage');
    await call('HeapProfiler.collectGarbage');
    const { nodes } = await call('Memory.getDOMCounters');
    const counts = await evaluate(`({
      created: preloads.length,
      alive: preloads.filter(ref => ref.deref()).length,
    })`);
    console.log(JSON.stringify({ ...counts, nodes, documentRequests, imageRequests }));
    assert(counts.created >= 8, 'The background queue must be exercised');
    assert.equal(documentRequests, 1, 'Cancelling artwork must not reload the document');
    assert.equal(counts.alive, 0, 'Cancelled preloads should be collectible on Books');
  } else if (mode === 'preload') {
    for (const [width, height] of [[1920, 1080], [390, 844]]) {
      await call('Page.navigate', { url: 'about:blank' });
      await call('Network.clearBrowserCache');
      await call('Storage.clearDataForOrigin', { origin: base, storageTypes: 'local_storage' });
      await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 });
      served.clear();
      await call('Page.navigate', { url: base + '/tv/' });
      await until(() => evaluate(ready), 'first complete shelf');
      assert.equal(await evaluate(title), 'Shelf 0');
      assert(served.size < media.length, 'The first shelf should be usable during preload');
      await until(() => served.size === media.length, 'all library posters before any navigation', 60000);

      const before = imageRequests;
      await evaluate('document.querySelectorAll(".tv-shelf-link")[23].click()');
      await until(() => evaluate(`${title} === 'Shelf 23' && ${ready}`), 'last shelf with artwork');
      const nextPage = 'document.querySelector(".tv-set-control").click()';
      for (const index of [14, 28]) {
        await evaluate(nextPage);
        await until(() => evaluate(`${images}[0].src.endsWith('/23-${index}.jpg') && ${ready}`), 'cached row set');
      }
      assert.equal(imageRequests, before, 'Navigating preloaded shelves and sets should reuse artwork');
      // Revisit a recently viewed set and inspect the first animation frame that displays it.
      const returned = await evaluate(`(async () => {
        const shelves = document.querySelectorAll('.tv-shelf-link');
        const previousPosters = ${images};
        shelves[22].click();
        async function firstVisibleFrame(name) {
          for (let i = 0; i < 180; i++) {
            await new Promise(requestAnimationFrame);
            if (${title} !== name) continue;
            const current = ${images};
            return {
              posters: current.length,
              ready: current.filter(image => image.dataset.tvArtwork === 'ready'
                && getComputedStyle(image).visibility === 'visible').length,
              opacity: Number(getComputedStyle(current[0].closest('.tv-poster-grid')).opacity),
            };
          }
          throw new Error('Shelf did not become visible: ' + name);
        }
        await firstVisibleFrame('Shelf 22');
        shelves[23].click();
        const frame = await firstVisibleFrame('Shelf 23');
        const current = ${images};
        const reused = current.every((image, index) => image === previousPosters[index]);
        shelves[0].click();
        const evicted = await firstVisibleFrame('Shelf 0');
        const grid = ${images}[0].closest('.tv-poster-grid');
        return { ...frame, reused, evictedReady: evicted.ready, mountedSets: grid.parentElement.querySelectorAll(':scope > .tv-poster-grid').length };
      })()`);
      assert.equal(returned.ready, 14);
      assert.equal(returned.opacity, 1);
      assert(returned.reused);
      assert.equal(returned.evictedReady, 14);
      assert(returned.mountedSets <= 3);
      assert.equal(imageRequests, before, 'Revisiting a set should reuse artwork');

      const postersPreloaded = served.size;
      const navigationRequests = imageRequests - before;
      for (const section of ['book', 'game']) {
        await evaluate('document.querySelector(".tv-library").click()');
        await evaluate(`document.querySelector('[data-tv-focus="panel:library:static-${section}"]').click()`);
        await until(() => evaluate(`${title} === '${section} shelf 0' && ${ready}`), 'first ' + section + ' shelf');
        // Distant sets would have been requested by the background queue by now.
        await delay(1500);
        assert(!served.has('/art/' + section + '1-14.jpg'), section + ' artwork should wait for navigation');
        await evaluate(`document.querySelector('[data-tv-focus="shelf:${section}1"]').click()`);
        await until(() => evaluate(`${title} === '${section} shelf 1' && ${ready}`), 'second ' + section + ' shelf');
        await evaluate(nextPage);
        await until(() => evaluate(`${images}[0].src.endsWith('/${section}1-14.jpg') && ${ready}`), 'on-demand row set');
        assert(served.has('/art/' + section + '1-14.jpg'));
      }
      console.log(JSON.stringify({ width, height, postersPreloaded, navigationRequests, returned, onDemand: ['book', 'game'] }));
    }
  } else await benchmarkTv();
  async function benchmarkTv() {
    await call('Page.navigate', { url: base + '/tv/' });
    await until(() => evaluate(ready), 'first complete shelf', mode === 'history' ? 60000 : 20000);
    const coldReady = await evaluate('performance.now()');
    const initialRequests = imageRequests;
    if (mode === 'reduced') assert(!requested.some((url) => url.startsWith('/art/23-')));
    const keys = { ArrowRight: 39, ArrowLeft: 37, ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27 };
    const keyEvent = (key, type, autoRepeat = false) =>
      call('Input.dispatchKeyEvent', {
        key,
        code: key,
        type,
        autoRepeat,
        windowsVirtualKeyCode: keys[key],
        nativeVirtualKeyCode: keys[key],
        ...(key === 'Enter' && type === 'rawKeyDown' ? { type: 'keyDown', text: '\r' } : {}),
      });
    async function press(key) {
      await keyEvent(key, 'rawKeyDown');
      await keyEvent(key, 'keyUp');
    }
    await press('ArrowRight');
    await press('ArrowRight');
    assert.equal(await evaluate(active), 'shelf:s0');
    if (mode === 'history') {
      // Seed the same persisted shape as a user who has visited every shelf.
      // Read the actual key so account and library scoping stay under test.
      const key = 'Object.keys(localStorage).find(k => k.startsWith("media-room:tv:"))';
      await until(() => evaluate(key), 'first position save');
      const record = JSON.stringify(await evaluate(key));
      await call('Page.navigate', { url: 'about:blank' });
      await until(() => evaluate('location.href === "about:blank"'), 'blank');
      await call('Page.addScriptToEvaluateOnNewDocument', { source: `
        if (location.origin === ${JSON.stringify(base)}) {
          const shelves = {};
          for (let i = 0; i < ${shelfCount}; i++) {
            const page = i < 24 ? i % 3 : 0;
            shelves['s' + i] = { page, focus: 'pick', item: 'item:' + i + '-' + (i < 24 ? page * 14 + 3 : 0) };
          }
          localStorage.setItem(${record}, JSON.stringify({ shelfId: 's0', shelves }));
        }
      ` });
      await call('Page.navigate', { url: base + '/tv/' });
      await until(() => evaluate(ready), 'opening with full history', 60000);
      await press('ArrowRight');
      await press('ArrowDown');
      assert.equal(await evaluate(active), 'item:0-3');
      await delay(500);
      await evaluate('keyRuns.length = 0');
      const start = await metrics();
      for (let i = 0; i < 60; i++) {
        await press(i % 2 ? 'ArrowLeft' : 'ArrowRight');
        await delay(65);
      }
      const end = await metrics();
      await until(() => evaluate('keyRuns[59]?.secondFrame'), 'last poster movement');
      const moves = await evaluate('keyRuns.slice()');
      assert.equal(moves.length, 60);
      moves.forEach((move, i) => assert.equal(move.target, i % 2 ? 'item:0-3' : 'item:0-4'));
      // Finish on a title that cannot be present in an earlier timer flush.
      await press('ArrowDown');
      assert.equal(await evaluate(active), 'item:0-10');
      await until(() => evaluate(`JSON.parse(localStorage.getItem(${record})).shelves.s0.focus === 'item:0-10'`), 'latest item');
      const history = await evaluate(`JSON.parse(localStorage.getItem(${record}))`);
      assert.equal(history.shelfId, 's0');
      assert.equal(history.shelves.s0.item, 'item:0-10');
      assert.deepEqual(history.shelves.s1, { page: 1, focus: 'pick', item: 'item:1-17' });
      assert.equal(Object.keys(history.shelves).length, shelfCount);
      console.log(JSON.stringify({ cpu: Number(cpu), shelfCount, moves, scriptMs: 1000 * (end.ScriptDuration - start.ScriptDuration) }));
      return;
    }
    if (mode === 'opening') {
      // The first two presses race the cold raster and the first position save.
      await until(() => evaluate('keyRuns[1]?.secondFrame && performance.getEntriesByType("first-input").length'), 'first input');
      const initial = await evaluate(`({
        keys: keyRuns.slice(),
        duration: performance.getEntriesByType('first-input')[0].duration,
        fallbackVisible: ${images}.some(image => image.nextElementSibling.lastElementChild.getClientRects().length > 0),
      })`);
      assert.deepEqual(initial.keys.map(k => k.target), ['pick', 'shelf:s0']);
      assert(!initial.fallbackVisible, 'decoded posters should cover the fallback contents');

      // Switch libraries immediately after moving, then restore the page and item.
      await press('ArrowLeft');
      await evaluate('document.querySelector(".tv-set-control").click()');
      await until(() => evaluate(`${images}[0].src.endsWith('/0-14.jpg') && ${ready}`), 'second set');
      await press('ArrowUp');
      assert.equal(await evaluate(active), 'item:0-24');
      await press('ArrowRight');
      assert.equal(await evaluate(active), 'item:0-25');
      await selectLibrary('book', 'book shelf 0');
      await evaluate(`document.querySelector('[data-tv-focus="shelf:book1"]').click()`);
      await until(() => evaluate(`${title} === 'book shelf 1' && ${ready}`), 'book shelf change');
      await selectLibrary('screen', 'Shelf 0');
      assert(await evaluate(`${images}[0].src.endsWith('/0-14.jpg')`));
      await evaluate('document.querySelector(".tv-search-trigger").focus()');
      await press('ArrowRight');
      assert.equal(await evaluate(active), 'item:0-25');

      // The selected shelf must still win after the first shelf changes order.
      shelves.reverse();
      shelves.forEach((s, index) => { s.position = index; });
      await call('Page.navigate', { url: 'about:blank' });
      await until(() => evaluate('location.href === "about:blank"'), 'pagehide');
      await call('Page.navigate', { url: base + '/tv/' });
      await until(() => evaluate(ready), 'restored room');
      assert.equal(await evaluate('document.querySelector(".tv-shelf-link").textContent'), 'Shelf 23');
      assert.equal(await evaluate(title), 'Shelf 0');
      await press('ArrowRight');
      assert.equal(await evaluate(active), 'item:0-25');
      await evaluate(`document.querySelector('[data-tv-focus="shelf:s2"]').click()`);
      await until(() => evaluate(`${title} === 'Shelf 2' && ${images}[0]?.dataset.tvArtwork === 'failed'`), 'failed artwork');
      assert(await evaluate(`${images}[0].nextElementSibling.lastElementChild.getClientRects().length > 0`),
        'failed artwork must still show its fallback');
      await selectLibrary('book', 'book shelf 1');
      console.log(JSON.stringify({ cpu: Number(cpu), mbps, coldReady, initial }));
      return;
    }
    if (route) {
      const steps = [];
      const sign = route === 'up' ? -1 : 1;
      let cursor = 0;
      const step = async (delta, dwell, phase) => {
        await delay(dwell);
        const key = delta > 0 ? 'ArrowDown' : 'ArrowUp';
        const index = cursor + delta;
        const name = 'Shelf ' + index;
        const count = () => requested.filter(p => p.startsWith('/art/' + index + '-')).length;
        const prior = count();
        await keyEvent(key, 'rawKeyDown');
        for (let i = 1; i < Math.abs(delta); i++) {
          await delay(125);
          await keyEvent(key, 'rawKeyDown', true);
        }
        assert.equal(await evaluate(active), 'shelf:s' + index);
        const onRelease = count();
        await keyEvent(key, 'keyUp');
        await until(() => evaluate(`tvRuns.length > ${steps.length}`), 'ready ' + name);
        assert.equal(await evaluate(active), 'shelf:s' + index);
        assert.equal(await evaluate(title), name);
        assert(await evaluate(`${images}.every(i => i.src.includes('/art/${index}-'))`));
        steps.push({ index, phase, dwell, prior, onRelease, ...(await evaluate('tvRuns.at(-1)')) });
        cursor = index;
      };
      if (route === 'holds') {
        for (const n of [3, 4, 3, 5, 4, 4, -4, -4, -5, -3, -4, -3]) await step(n, 100, 'held');
      } else {
        if (route === 'up') {
          await evaluate("document.querySelectorAll('.tv-shelf-link')[23].click()");
          await until(() => evaluate(`${title} === 'Shelf 23' && ${ready}`), 'end of rail');
          cursor = 23;
        }
        for (const ms of [0, 300, 800]) await step(sign, ms, 'near');
        await step(sign * 9, 100, 'held');
        for (const ms of [0, 300, 800, 0, 300, 800]) await step(sign, ms, 'far');
        for (let i = 0; i < 4; i++) await step(-sign, 70, 'return');
        await step(-sign * 6, 100, 'held');
        for (const ms of [0, 300, 800]) await step(-sign, ms, 'reversed');
      }
      const keys = await evaluate('keyRuns.slice()');
      console.log(JSON.stringify({
        route, cpu: Number(cpu), mbps, coldReady, initialRequests, steps, keys, imageRequests,
        unique: new Set(requested).size, sizes: variants.map(b => b.length), elapsed: await evaluate('performance.now()'),
      }));
      return;
    }
    if (mode === 'pacing' || mode === 'pacing-short') {
      // Isolate switching cost from downloads. A retained grid and a new grid
      // should respond at similar times, without revealing passed shelves.
      await until(() => served.size === media.length, 'background preload', 60000);
      const before = imageRequests;
      await evaluate(`window.tvRuns.length = window.keyRuns.length = 0;
        window.shown = [];
        new MutationObserver(() => shown.push(${title})).observe(
          document.getElementById('tv-shelf-title'), {childList:true, characterData:true, subtree:true}
        );`);
      const steps = [];
      let index = 0;
      for (const direction of [...Array(8).fill(1), -1, 1, -1, 1, -1, 1, -1, 1]) {
        index += direction;
        await press(direction > 0 ? 'ArrowDown' : 'ArrowUp');
        await until(() => evaluate('tvRuns.length > ' + steps.length), 'preview ready');
        const sample = await evaluate('tvRuns.at(-1)');
        assert.equal(sample.name, 'Shelf ' + index);
        assert.equal(await evaluate(active), 'shelf:s' + index);
        steps.push(sample);
      }
      const keys = await evaluate('keyRuns.slice()');
      const bursts = [];
      // Time the gaps inside the browser, avoiding a CDP round trip per tap.
      for (const [direction, gap] of [[1, 100], [-1, 100], [1, 65], [-1, 65]]) {
        const start = await metrics();
        const burst = await evaluate(`(async () => {
          window.keyRuns.length = window.shown.length = 0;
          const key = '${direction > 0 ? 'ArrowDown' : 'ArrowUp'}';
          const gaps = [];
          // Sample continuously so headless Chrome does not coalesce idle
          // timers between taps. Keep the actual input and frame gaps.
          const frames = [];
          let lastFrame = performance.now();
          let frameId;
          function sampleFrame() {
            const now = performance.now();
            frames.push(now - lastFrame);
            lastFrame = now;
            frameId = requestAnimationFrame(sampleFrame);
          }
          frameId = requestAnimationFrame(sampleFrame);
          let previous;
          for (let i = 1; i <= 7; i++) {
            if (previous) {
              await new Promise(resolve => setTimeout(resolve, ${gap}));
              gaps.push(performance.now() - previous);
            }
            document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}));
            if (${active} !== 'shelf:s' + (${index} + ${direction} * i)) throw Error('Incorrect rail focus');
            document.activeElement.dispatchEvent(new KeyboardEvent('keyup', {key, bubbles:true}));
            previous = performance.now();
          }
          cancelAnimationFrame(frameId);
          for (let frame = 0; frame < 180; frame++) {
            await new Promise(requestAnimationFrame);
            if (${title} === 'Shelf ${index + direction * 7}' && ${ready}) {
              return {gap:${gap}, gaps, frames, keys:keyRuns.slice(), shown:shown.slice(), ready:performance.now()-previous};
            }
          }
          throw Error('Burst did not settle');
        })()`);
        index += direction * 7;
        const end = await metrics();
        assert.deepEqual(burst.shown, ['Shelf ' + index], 'Only the destination should appear during rapid taps');
        bursts.push({ ...burst, taskMs: (end.TaskDuration - start.TaskDuration) * 1000 });
      }
      // Keep the key down past the scroll boundary and reverse to the
      // starting shelf. Every intermediate link must have visible focus.
      await evaluate('window.keyRuns.length = window.shown.length = 0');
      const scrollStart = await metrics();
      for (const direction of [1, -1]) {
        for (let i = 0; i < 15; i++) {
          index += direction;
          await keyEvent(direction > 0 ? 'ArrowDown' : 'ArrowUp', 'rawKeyDown');
          assert.equal(await evaluate(active), 'shelf:s' + index);
          assert(await evaluate(`(() => {
            const link = document.activeElement;
            const bounds = link.getBoundingClientRect();
            const rail = link.closest('nav').getBoundingClientRect();
            return bounds.top >= rail.top - 1 && bounds.bottom <= rail.bottom + 1
              && getComputedStyle(link).outlineStyle !== 'none';
          })()`), 'Focused shelf should be outlined and in view');
          await delay(50);
        }
      }
      await keyEvent('ArrowDown', 'keyUp');
      await keyEvent('ArrowUp', 'keyUp');
      const scrollEnd = await metrics();
      const scroll = await evaluate('({keys:keyRuns.slice(), shown:shown.slice()})');
      scroll.work = Object.fromEntries(Object.keys(scrollEnd).map((key) => [key, scrollEnd[key] - scrollStart[key]]));
      assert.equal(scroll.keys.length, 30);
      assert.deepEqual(scroll.shown, []);
      assert.equal(imageRequests, before);
      console.log(JSON.stringify({ cpu:Number(cpu), fresh:steps.slice(0, 8), retained:steps.slice(8), keys, bursts, scroll }, null, 2));
      return;
    }
    if (mode === 'filters') {
      await press('Escape');
      await press('Enter');
      await until(() => evaluate(`${active} === 'search:input'`), 'search field');
      await evaluate(`document.querySelector('[data-tv-focus="search:advanced"]').click()`);
      await until(() => evaluate(`${active} === 'panel:back'`), 'advanced panel');
      await evaluate(`document.querySelector('[data-tv-focus="panel:group:type"]').click()`);
      await until(() => evaluate(`${active} === 'panel:option:0'`), 'Film option');
      const count = "document.querySelectorAll('.tv-results-grid button').length";
      const selected = "document.activeElement.getAttribute('aria-pressed') === 'true'";
      await evaluate(`window.filterRuns = [];
        window.addEventListener('keydown', event => {
          if (event.key !== 'Enter' || filterRuns.length >= 6) return;
          const start = performance.now();
          const next = !(${selected});
          const sample = {next};
          filterRuns.push(sample);
          function frame() {
            if ((${selected}) === next) {
              if (sample.feedback === undefined) {
                sample.feedback = performance.now() - start;
                requestAnimationFrame(() => { sample.following = performance.now() - start; });
              }
              if (${count} === (next ? ${media.length} : 0)) {
                sample.results = performance.now() - start;
                return;
              }
            }
            requestAnimationFrame(frame);
          }
          requestAnimationFrame(frame);
        }, true);`);
      const before = await metrics();
      for (let i = 0; i < 6; i++) {
        await press('Enter');
        await until(() => evaluate(`!!filterRuns[${i}]?.results && !!filterRuns[${i}]?.following`), 'matching results');
        assert.equal(await evaluate(active), 'panel:option:0');
        await delay(100);
      }
      const after = await metrics();
      const samples = await evaluate('filterRuns.slice()');
      // Exit before a large preview finishes. Activating Search must always
      // see the latest choices, even after a rapid select / deselect burst.
      const start = performance.now();
      for (let i = 0; i < 3; i++) {
        await press('Enter');
        assert.equal(await evaluate(selected), i % 2 === 0);
        await delay(90);
      }
      await press('Escape');
      await until(() => evaluate(`${active} === 'panel:group:type'`), 'selected group');
      await press('Escape');
      await until(() => evaluate(`${active} === 'search:advanced'`), 'advanced closed');
      assert.equal(await evaluate(count), media.length);
      const burst = performance.now() - start;
      await press('ArrowDown');
      assert(await evaluate(`${active}?.startsWith('result:')`));
      const original = await evaluate(active);
      await press('Enter');
      await until(() => evaluate('!!document.querySelector(".media-drawer")'), 'filtered drawer');
      await press('Escape');
      await until(() => evaluate(`${active} === '${original}'`), 'filtered result focus');
      // A new search must start empty, even if the old one was filtered.
      await press('Escape');
      await until(() => evaluate(`${active} === 'left:search'`), 'search closed');
      await press('Enter');
      await until(() => evaluate(`${active} === 'search:input'`), 'new search');
      assert.equal(await evaluate(count), 0);
      assert.equal(await evaluate('document.querySelector(".tv-search-fields small")'), null);
      console.log(JSON.stringify({samples, burst, work:Object.fromEntries(
        Object.keys(after).map(k => [k, after[k] - before[k]]))}));
      return;
    }
    if (mode === 'lists') {
      // Exercise the same number of real key events near the end of each
      // list. Keep background networking out of the focus measurements.
      async function sweep(selector, index, id) {
        await evaluate(`document.querySelectorAll('${selector}')[${index}].focus()`);
        assert.equal(await evaluate(active), id + index);
        await delay(250);
        await evaluate('keyRuns.length = 0');
        const before = await metrics();
        for (const step of [1, -1]) {
          const key = step > 0 ? 'ArrowDown' : 'ArrowUp';
          for (let i = 0; i < 15; i++) {
            await keyEvent(key, 'rawKeyDown');
            index += step;
            assert.equal(await evaluate(active), id + index);
            assert(await evaluate(`(() => {
              const button = document.activeElement;
              const b = button.getBoundingClientRect(), list = button.parentElement.getBoundingClientRect();
              return b.top >= list.top - 1 && b.bottom <= list.bottom + 1 && getComputedStyle(button).outlineStyle !== 'none';
            })()`), 'Visible outlined list focus');
            await delay(50);
          }
        }
        await keyEvent('ArrowDown', 'keyUp');
        await keyEvent('ArrowUp', 'keyUp');
        await until(() => evaluate('keyRuns.length === 30 && keyRuns.every(k => k.secondFrame != null)'), 'list frames');
        const after = await metrics();
        return { keys:await evaluate('keyRuns.slice()'), work:Object.fromEntries(
          Object.keys(after).map(k => [k, after[k] - before[k]])) };
      }
      const rail = await sweep('.tv-shelf-link', shelfCount - 16, 'shelf:s');
      await press('Escape');
      await until(() => evaluate(`${active} === 'left:search'`), 'search trigger');
      await press('Enter');
      await until(() => evaluate(`${active} === 'search:input'`), 'search');
      await evaluate(`document.querySelector('[data-tv-focus="search:advanced"]').click()`);
      await until(() => evaluate(`${active} === 'panel:back'`), 'advanced options');
      await press('ArrowDown');
      assert.equal(await evaluate(active), 'panel:group:shelf');
      await press('Enter');
      await until(() => evaluate(`${active} === 'panel:option:0'`), 'shelf filters');
      await press('ArrowUp');
      assert.equal(await evaluate(active), 'panel:back');
      await press('ArrowDown');
      assert.equal(await evaluate(active), 'panel:option:0');
      // A hidden or disabled control is never a stop in either direction.
      await evaluate(`(() => {
        const buttons = document.querySelectorAll('.tv-option');
        buttons[1].hidden = true;
        buttons[2].disabled = true;
        buttons[3].setAttribute('inert', '');
        buttons[4].style.visibility = 'hidden';
      })()`);
      await press('ArrowDown');
      assert.equal(await evaluate(active), 'panel:option:5');
      await press('ArrowUp');
      assert.equal(await evaluate(active), 'panel:option:0');
      await evaluate(`(() => {
        const buttons = document.querySelectorAll('.tv-option');
        buttons[1].hidden = false;
        buttons[2].disabled = false;
        buttons[3].removeAttribute('inert');
        buttons[4].style.visibility = '';
      })()`);
      const filters = await sweep('.tv-option', shelfCount - 16, 'panel:option:');
      // Take a separate untimed sample of actual layout queries.
      filters.rectReads = await evaluate(`(() => {
        const original = Element.prototype.getClientRects;
        let calls = 0;
        try {
          Element.prototype.getClientRects = function () {
            calls++;
            return original.call(this);
          };
          document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowDown', bubbles:true, cancelable:true}));
          return calls;
        } finally {
          Element.prototype.getClientRects = original;
        }
      })()`);
      assert.equal(await evaluate(active), 'panel:option:' + (shelfCount - 15));
      await evaluate(`document.querySelector('.tv-option-list').lastElementChild.focus()`);
      await press('ArrowDown');
      assert.equal(await evaluate(active), 'panel:option:' + (shelfCount - 1));
      await press('Escape');
      await until(() => evaluate(`${active} === 'panel:group:shelf'`), 'back to groups');
      await evaluate(`document.querySelector('.tv-option-list').lastElementChild.focus()`);
      await press('ArrowDown');
      assert.equal(await evaluate(active), 'panel:clear');
      await press('ArrowUp');
      assert(await evaluate(`document.activeElement === document.querySelector('.tv-option-list').lastElementChild`));
      console.log(JSON.stringify({shelfCount, cpu:Number(cpu), rail, filters}));
      return;
    }
    if (mode === 'turns') {
      const samples = [];
      // Each trial starts at a new shelf with no mounted adjacent set.
      for (let index = 0; index < 12; index++) {
        await evaluate(`document.querySelectorAll('.tv-shelf-link')[${index}].click()`);
        await until(() => evaluate(`${title} === 'Shelf ${index}' && ${ready}`), 'opening set');
        await press('ArrowLeft');
        await press('ArrowDown');
        const edge = index % 2 === 1;
        const dwell = [0, 100, 250][Math.floor(index / 2) % 3];
        const start = await evaluate('performance.now()');
        for (const key of edge ? ['ArrowRight', 'ArrowRight', 'ArrowRight'] : ['ArrowDown', 'ArrowDown']) {
          await press(key);
          if (dwell) await delay(dwell);
        }
        assert.equal(await evaluate(active), edge ? 'item:' + index + '-6' : 'sets');
        await evaluate(`window.turn = null;
          window.addEventListener('keydown', () => {
            const key = performance.now();
            let visible;
            function observe() {
              if (${images}[0]?.src.endsWith('/${index}-14.jpg')) {
                const first = visible === undefined;
                visible ??= performance.now() - key;
                if (${ready}) {
                  window.turn = {first, visible, ready:performance.now()-key, total:performance.now()-${start}};
                  return;
                }
              }
              requestAnimationFrame(observe);
            }
            requestAnimationFrame(observe);
          }, {once:true,capture:true})`);
        await press('ArrowRight');
        await until(() => evaluate('!!turn'), 'next set');
        assert.equal(await evaluate(active), edge ? 'item:' + index + '-14' : 'sets');
        samples.push({edge,dwell,...await evaluate('turn')});
        await press('Escape');
      }
      console.log(JSON.stringify({samples}));
      return;
    }
    if (mode === 'confirm') {
      const drawerTitle = 'document.querySelector(".media-drawer")?.getAttribute("aria-label")';
      await press('ArrowLeft');
      await press('ArrowDown');
      for (let i = 0; i < 3; i++) await press('ArrowRight');
      assert.equal(await evaluate(active), 'item:0-6');
      const confirmations = [];
      await evaluate(`window.activations = [];
        window.addEventListener('click', event => {
          const poster = event.target.closest('.tv-poster-open');
          if (poster) activations.push(poster.dataset.tvFocus);
        }, true);`);
      for (const [key, index] of [['Enter', 15], ['Select', 29]]) {
        await press('ArrowRight');
        await press('ArrowRight');
        const origin = await evaluate(`(() => {
          const repeated = new KeyboardEvent('keydown', {key:'Enter', repeat:true, bubbles:true, cancelable:true});
          document.activeElement.dispatchEvent(repeated);
          if (!repeated.defaultPrevented) throw new Error('Repeated Enter was accepted');
          return ${active};
        })()`);
        assert.equal(origin, 'item:0-' + (index - 9), 'must confirm while the outgoing grid still has focus');
        const start = performance.now();
        if (key === 'Enter') await press('Enter');
        else await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Select', bubbles:true, cancelable:true}))`);
        await until(() => evaluate(drawerTitle), 'selected item drawer');
        const actual = await evaluate(drawerTitle);
        confirmations.push({key, origin, actual, elapsed:performance.now() - start});
        assert.equal(actual, 'Film 0 / ' + index);
        await press('Escape');
        await until(() => evaluate(`${active} === 'item:0-${index}'`), 'return to selected title');
        await until(() => evaluate(ready), 'destination posters');
        assert.equal(await evaluate(active), 'item:0-' + index);
        if (key === 'Enter') for (let i = 0; i < 5; i++) await press('ArrowRight');
      }
      assert.deepEqual(await evaluate('activations'), ['item:0-15', 'item:0-29']);
      console.log(JSON.stringify({confirmations}));
      return;
    }
    if (mode === 'boundary') {
      const burst = async (...directions) => {
        for (const direction of directions) await press('Arrow' + direction);
      };
      const onPage = (start) => `${images}[0].src.endsWith('/0-${start}.jpg') && ${ready}`;
      await burst('Left', 'Down', 'Right', 'Right', 'Right');
      assert.equal(await evaluate(active), 'item:0-6');
      await burst('Right', 'Right', 'Right');
      await until(() => evaluate(onPage(14)), 'second set');
      assert.equal(await evaluate(active), 'item:0-16');
      await burst('Left', 'Left', 'Left');
      await until(() => evaluate(onPage(0)), 'first set');
      assert.equal(await evaluate(active), 'item:0-6');
      await burst('Right', 'Left');
      await delay(350);
      assert.equal(await evaluate(active), 'item:0-6');
      await burst('Down', 'Right', 'Up', 'Right');
      await until(() => evaluate(onPage(14)), 'row change during set switch');
      assert.equal(await evaluate(active), 'item:0-15');
      await burst('Down', 'Down', 'Left');
      await until(() => evaluate(onPage(0)), 'first set via controls');
      assert.equal(await evaluate(active), 'sets');
      await burst('Right', 'Right');
      await until(() => evaluate(onPage(28)), 'third set via controls');
      assert.equal(await evaluate(active), 'sets');
      await burst('Up');
      assert.equal(await evaluate(active), 'item:0-38');
      await burst('Down', 'Down', 'Down', 'Up');
      await until(() => evaluate(`${title} === 'Shelf 2' && ${ready}`), 'two shelves via controls');
      assert.equal(await evaluate(active), 'item:2-10');
      await burst('Up', 'Up', 'Up', 'Up', 'Down');
      await until(() => evaluate(onPage(28)), 'return to saved page');
      assert.equal(await evaluate(active), 'item:0-31');
      await evaluate("document.querySelectorAll('.tv-shelf-link')[3].click()");
      await until(() => evaluate(`${title} === 'Shelf 3' && ${ready}`), 'fresh shelf');
      await burst('Left', 'Down', 'Right', 'Right', 'Right', 'Right', 'Up', 'Right');
      assert.equal(await evaluate(active), 'shelf:s3');
      await until(() => evaluate(`${images}[0].src.endsWith('/3-14.jpg') && ${ready}`), 'rail after page turn');
      await burst('Left', 'Down');
      assert.equal(await evaluate(active), 'item:3-14');
      console.log(JSON.stringify({burst:true, reversal:true, rowChange:true, sets:true, shelves:true, rail:true}));
      return;
    }
    if (mode === 'typing') {
      await press('Escape');
      await press('Enter');
      await until(() => evaluate(`${active} === 'search:input'`), 'search input');
      await press('Enter');
      const samples = [];
      async function type(text, query) {
        const expected = media.filter((item) => item.title.includes(query));
        const before = await metrics();
        const start = performance.now();
        await call('Input.insertText', { text });
        const ids = await evaluate(`[...document.querySelectorAll('.tv-results-grid button')].map(b => b.dataset.tvFocus)`);
        const elapsed = performance.now() - start;
        assert.deepEqual(ids, expected.map((item) => 'result:' + item.item_id));
        assert.equal(await evaluate(active), 'search:input');
        const after = await metrics();
        samples.push({query, count:ids.length, elapsed, scriptMs:1000*(after.ScriptDuration-before.ScriptDuration)});
      }
      let query = '';
      for (const text of ['F', 'i', 'l', 'm', ' ', '1', '0']) {
        query += text;
        await type(text, query);
      }
      await press('Enter');
      await until(() => evaluate(`${active} === 'result:10-0'`), 'submitted result');
      await press('Enter');
      await until(() => evaluate('!!document.querySelector(".media-drawer")'), 'result drawer');
      await press('Escape');
      await until(() => evaluate(`${active} === 'result:10-0'`), 'result restoration');
      await evaluate(`document.querySelector('[data-tv-focus="search:advanced"]').click()`);
      await until(() => evaluate(`${active} === 'panel:back'`), 'advanced search');
      await evaluate(`document.querySelector('[data-tv-focus="panel:group:shelf"]').click()`);
      await until(() => evaluate(`${active} === 'panel:option:0'`), 'shelf options');
      await press('Enter');
      await until(() => evaluate('!!document.querySelector(".tv-search-results .tv-empty")'), 'no matches on shelf zero');
      await press('Enter');
      await until(() => evaluate('document.querySelectorAll(".tv-results-grid button").length === 42'), 'restored results');
      await press('Escape');
      await press('Escape');
      await until(() => evaluate(`${active} === 'search:advanced'`), 'filter focus restoration');
      // Regroup titles across row boundaries too. Whole-row reuse cannot
      // help when each shelf contributes eleven of its original 42 titles.
      await evaluate(`(() => {
        const input = document.querySelector('.tv-search-entry input');
        input.focus();
        input.click();
        input.select();
      })()`);
      await type('/', '/');
      await type(' 1', '/ 1');
      console.log(JSON.stringify({samples}));
      return;
    }
    if (mode === 'focus') {
      // Left should enter the destination even if its preview is already decoding.
      await press('ArrowDown');
      await until(() => evaluate('!!document.querySelector(".tv-poster-grid[hidden]")'), 'staged shelf');
      assert.equal(await evaluate(title), 'Shelf 0');
      await press('ArrowLeft');
      await until(() => evaluate(`${title} === 'Shelf 1'`), 'entered shelf');
      assert.equal(await evaluate(active), 'pick');
      await press('ArrowDown');
      await until(() => evaluate(ready), 'slow artwork');
      assert.equal(await evaluate(active), 'item:1-3');
      console.log(JSON.stringify({enteredWhileDecoding:true, focus:await evaluate(active)}));
      return;
    }
    const samples = [];
    const screenshots = [];
    // Sample the deterministic textured artwork separately from the latency test.
    // The capture itself can add delay, so record a time bracket for each frame.
    async function sampleArtwork(targetMs) {
      await delay(targetMs);
      const before = await evaluate(`({time:performance.now()-lastRelease, title:${title},
        positions:${images}.map(image => {
          const r = image.getBoundingClientRect();
          return [Math.round(r.x+r.width/2), Math.round(r.y+r.height/2)];
        })})`);
      const { data } = await call('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
      const end = await evaluate('performance.now()-lastRelease');
      const textured = await evaluate(`(async () => {
        const image = new Image();
        image.src = 'data:image/jpeg;base64,${data}';
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 16;
        const context = canvas.getContext('2d', {willReadFrequently:true});
        return ${JSON.stringify(before.positions)}.filter(([x,y]) => {
          context.drawImage(image, x-8, y-8, 16, 16, 0, 0, 16, 16);
          const pixels = context.getImageData(0,0,16,16).data;
          let min = 255, max = 0;
          for (let i=0; i<pixels.length; i+=4) {
            min = Math.min(min,pixels[i]);
            max = Math.max(max,pixels[i]);
          }
          return max-min > 30;
        }).length;
      })()`);
      screenshots.push({targetMs, start:before.time, end, title:before.title, textured});
    }
    const before = await metrics();
    for (const [direction, count] of ['shelves', 'paint'].includes(mode)
      ? [
          ['ArrowDown', 8],
          ['ArrowUp', 8],
        ]
      : []) {
      for (let i = 0; i < count; i++) {
        await press(direction);
        if (mode === 'paint' && direction === 'ArrowDown') await sampleArtwork([600,800,1000,1200][i%4]);
        await until(() => evaluate('tvRuns.length > ' + samples.length), 'destination artwork');
        samples.push(await evaluate('tvRuns.at(-1)'));

      }
    }
    const after = await metrics();
    const work = Object.fromEntries(Object.keys(after).map((key) => [key, after[key] - before[key]]));
    await press('ArrowLeft');
    await press('ArrowDown');
    const firstPoster = await evaluate(active);
    assert(firstPoster?.startsWith('item:'));
    await delay(100);
    await evaluate('keyRuns.length=0');
    for (let i = 0; i < 32; i++) {
      await press(i % 2 ? 'ArrowLeft' : 'ArrowRight');
      await delay(75);
    }
    assert.equal(await evaluate(active), firstPoster);
    const posterKeys = await evaluate('keyRuns.slice()');
    assert.equal(posterKeys.length, 32);
    assert(posterKeys.every((k) => k.changed));
    const search = {};
    const stress = {};
    if (['stress', 'dwell', 'reduced'].includes(mode)) {
      const move = async (key, expected) => {
        await press(key);
        await until(() => evaluate(`${active} === ${JSON.stringify(expected)}`), expected);
      };
      await move('ArrowDown', 'item:0-10');
      await move('ArrowDown', 'sets');
      const switchShelf = async (index, direction) => {
        if (mode === 'dwell') await delay(550);
        const start = performance.now();
        await press(direction);
        await until(() => evaluate(`${title} === 'Shelf ${index}' && ${ready}`), 'direct shelf ' + index);
        assert.equal(await evaluate(active), 'sets');
        return performance.now() - start;
      };
      stress.direct = [];
      for (let i = 1; i <= 6; i++) stress.direct.push(await switchShelf(i, 'ArrowDown'));
      await move('ArrowRight', 'sets');
      await until(() => evaluate(`${images}[0].src.endsWith('/6-14.jpg') && ${ready}`), 'second page');
      await move('ArrowUp', 'item:6-24');
      await move('ArrowUp', 'item:6-17');
      for (let col = 4; col < 7; col++) await move('ArrowRight', 'item:6-' + (14 + col));
      await move('ArrowRight', 'item:6-28');
      await move('ArrowLeft', 'item:6-20');
      await move('ArrowUp', 'pick');
      await move('ArrowRight', 'shelf:s6');
      const heldAt = requested.length;
      await keyEvent('ArrowDown', 'rawKeyDown');
      for (let i = 0; i < 5; i++) {
        await delay(125);
        await keyEvent('ArrowDown', 'rawKeyDown', true);
      }
      assert.equal(await evaluate(title), 'Shelf 6');
      assert.equal(await evaluate(active), 'shelf:s12');
      stress.heldRequests = requested.slice(heldAt);
      if (mode === 'reduced') assert.deepEqual(stress.heldRequests, []);
      await keyEvent('ArrowDown', 'keyUp');
      await until(() => evaluate(`${title} === 'Shelf 12' && ${ready}`), 'held destination');
      const tapsAt = requested.length;
      for (let i = 13; i <= 19; i++) {
        await move('ArrowDown', 'shelf:s' + i);
        await delay(100);
      }
      await until(() => evaluate(`${title} === 'Shelf 19' && ${ready}`), 'tapped destination');
      stress.abandoned = requested.slice(tapsAt).filter((url) => !url.startsWith('/art/19-'));
      if (mode === 'reduced') assert.deepEqual(stress.abandoned, []);
      await keyEvent('ArrowUp', 'rawKeyDown');
      await until(() => evaluate(`${title} === 'Shelf 18' && ${ready}`), 'missing keyup recovery');
      await keyEvent('ArrowUp', 'keyUp');
      await move('ArrowUp', 'shelf:s17');
      await move('ArrowLeft', 'pick');
      await delay(500);
      assert.equal(await evaluate(title), 'Shelf 17');
      await move('ArrowRight', 'shelf:s17');
      await evaluate('document.querySelectorAll(".tv-shelf-link")[6].click()');
      await until(
        () => evaluate(`${title} === 'Shelf 6' && ${images}[0].src.endsWith('/6-14.jpg') && ${ready}`),
        'saved page',
      );
      await move('ArrowLeft', 'pick');
      await move('ArrowDown', 'item:6-20');
      await press('Enter');
      await until(() => evaluate('!!document.querySelector(".media-drawer")'), 'item drawer');
      await press('Escape');
      await until(() => evaluate(`${active} === 'item:6-20'`), 'drawer restoration');
    }
    if (mode === 'search') {
      await press('Escape');
      assert.equal(await evaluate(active), 'left:search');
      await press('Enter');
      await until(() => evaluate(`${active} === 'search:input'`), 'search input');
      await press('Enter');
      const queryStart = performance.now();
      await call('Input.insertText', { text: 'Film' });
      await until(
        () => evaluate('document.querySelectorAll(".tv-results-grid .tv-poster-open").length === ' + media.length),
        'all results',
        60000,
      );
      await press('Enter');
      await until(() => evaluate(`${active} === 'result:0-0'`), 'first result');
      search.queryToFocus = performance.now() - queryStart;
      await delay(400);
      await evaluate('keyRuns.length=0');
      const searchBefore = await metrics();
      const trace = [];
      const tracing = process.env.TV_TRACE === '1';
      let finish;
      const complete = new Promise((resolve) => {
        finish = resolve;
      });
      if (tracing) {
        socket.addEventListener('message', (event) => {
          const { method, params } = JSON.parse(event.data);
          if (method === 'Tracing.dataCollected') trace.push(...params.value);
          if (method === 'Tracing.tracingComplete') finish();
        });
        await call('Tracing.start', { categories: 'devtools.timeline,blink.user_timing,toplevel' });
      }
      search.dispatch = [];
      for (let i = 1; i <= 21; i++) {
        const started = performance.now();
        await press('ArrowDown');
        const item = i * 7;
        assert.equal(await evaluate(active), 'result:' + Math.floor(item / 42) + '-' + (item % 42));
        search.dispatch.push(performance.now() - started);
        await delay(85);
      }
      if (tracing) {
        await call('Tracing.end');
        await complete;
        const totals = {};
        for (const e of trace) {
          if (e.ph !== 'X' || !e.dur) continue;
          totals[e.name] = (totals[e.name] || 0) + e.dur / 1000;
        }
        search.profile = Object.entries(totals)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 30);
      }
      await until(() => evaluate('keyRuns.length === 21'), 'search keys');
      search.keys = await evaluate('keyRuns.slice()');
      const searchAfter = await metrics();
      search.work = Object.fromEntries(
        Object.keys(searchAfter).map((key) => [key, searchAfter[key] - searchBefore[key]]),
      );
      search.requests = imageRequests;
    }
    const summary = (a) => {
      const v = [...a].sort((l, r) => l - r);
      const pct = (p) => +v[Math.ceil(p * v.length) - 1].toFixed(2);
      return { n: v.length, p50: pct(0.5), p95: pct(0.95), max: pct(1) };
    };
    const shelfStats = (a) => ({
      commit: summary(a.map((s) => s.commit)),
      allLoaded: summary(a.map((s) => s.ready)),
      afterCommit: summary(a.map((s) => s.ready - s.commit)),
    });
    console.log(
      JSON.stringify(
        {
          chrome: await evaluate('navigator.userAgent'),
          cpu: Number(cpu),
          fixture: { shelves: shelves.length, items: media.length, jpegBytes: artwork.length, delayMs: 100 },
          coldReady,
          initialRequests,
          imageRequests,
          work,
          search,
          stress,
          firstVisits: samples.length && shelfStats(samples.slice(0, 8)),
          revisits: samples.length && shelfStats(samples.slice(8)),
          posterKeyHandler: summary(posterKeys.map((k) => k.handler)),
          posterKeyFrame: summary(posterKeys.map((k) => k.frame)),
          mode,
          screenshots,
          samples,
          posterKeys,
        },
        null,
        2,
      ),
    );
  }
} finally {
  socket?.close();
  const closed = once(browser, 'exit').catch(() => {});
  if (browser.exitCode === null && browser.kill()) await closed;
  server.closeAllConnections();
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }).catch(() => {});
}
