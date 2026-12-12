// Run against a production build. Only the temporary loopback server supplies data and artwork.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [dist = 'dist', chrome = process.env.CHROME_PATH, cpu = '6'] = process.argv.slice(2);
if (!chrome) throw new Error('Pass the build directory, Chrome executable and CPU throttle multiplier.');
const profile = await mkdtemp(path.join(os.tmpdir(), 'media-room-tv-'));
const shelves = Array.from({ length: 24 }, (_, s) => ({ shelf_id: 's' + s, name: 'Shelf ' + s, section: 'screen', position: s }));
const media = shelves.flatMap(({ shelf_id }, s) => Array.from({ length: 42 }, (_, i) => ({
  item_id: s + '-' + i, title: 'Film ' + s + ' / ' + i, type: 'film', year: 2000 + i % 25,
  format: 'DVD', star_rating: i % 6, lists: [shelf_id], list_positions: { [shelf_id]: i },
  poster_url: '/art/' + s + '-' + i + '.jpg',
})));
let artwork, imageRequests = 0;
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/media-data.json') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ media, mediaShelves: shelves }));
    } else if (url.pathname.startsWith('/art/')) {
      imageRequests++;
      await delay(100);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=3600' });
      res.end(artwork);
    } else {
      const file = path.resolve(dist, '.' + decodeURIComponent(url.pathname) + (url.pathname.endsWith('/') ? 'index.html' : ''));
      if (!file.startsWith(path.resolve(dist) + path.sep)) throw new Error('Invalid path');
      const bytes = await readFile(file);
      const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };
      res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
      res.end(bytes);
    }
  } catch { res.writeHead(404); res.end(); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
const browser = spawn(chrome, ['--headless=new', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--disable-extensions', '--remote-debugging-port=0',
  '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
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
  socket = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  let id = 0;
  const waiting = new Map();
  socket.onmessage = event => {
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
  const evaluate = async expression => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  // A reproducible textured 342 x 513 JPEG, a distinct cache key per title.
  artwork = Buffer.from(await evaluate(`(() => {
    const c = document.createElement('canvas'); c.width = 342; c.height = 513;
    const ctx = c.getContext('2d'), im = ctx.createImageData(342,513);
    let seed = 19;
    for (let i=0;i<im.data.length;i+=4) {
      seed = (Math.imul(seed,1664525)+1013904223)>>>0;
      im.data.set([seed>>>24,seed>>>16&255,seed>>>8&255,255],i);
    }
    ctx.putImageData(im,0,0); return c.toDataURL('image/jpeg',.8).split(',')[1];
  })()`), 'base64');
  await call('Network.enable');
  await call('Network.setBlockedURLs', { urls: ['https://*'] });
  await call('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await call('Emulation.setCPUThrottlingRate', { rate: Number(cpu) });
  await call('Page.enable');
  const active = 'document.activeElement.dataset.tvFocus';
  const title = 'document.querySelector("#tv-shelf-title")?.textContent';
  const images = '[...document.querySelectorAll(".tv-shelf-body > .tv-poster-grid img")]';
  const ready = images + '.length === 14 && ' + images + '.every(i => i.complete && i.naturalWidth)';
  // Each sample starts at the actual DOM event. rAF samples are pre-paint opportunities.
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `window.tvRuns = []; window.keyRuns = [];
    let keyStart, previous;
    window.addEventListener('keydown', e => {
      if (!e.key.startsWith('Arrow')) return;
      keyStart = performance.now(); previous = document.activeElement;
    },true);
    window.addEventListener('keydown', e => {
      if (!e.key.startsWith('Arrow')) return;
      const start = keyStart, handler = performance.now()-start, changed = previous !== document.activeElement;
      requestAnimationFrame(() => keyRuns.push({handler, frame:performance.now()-start,changed}));
    });
    window.addEventListener('keyup',e => {
      if (!['ArrowUp','ArrowDown'].includes(e.key) || !document.activeElement.matches('.tv-shelf-link')) return;
      const start = performance.now(), name = document.activeElement.textContent;
      let commit;
      function sample(){
        if (${title} === name){
          commit ??= performance.now()-start;
          if (${ready}){
            tvRuns.push({name,commit,ready:performance.now()-start}); return;
          }
        }
        if(performance.now()-start < 10000) requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    },true);` });
  await call('Page.navigate', { url: base + '/tv/' });
  await until(() => evaluate(ready), 'first complete shelf');
  const coldReady = await evaluate('performance.now()');
  const initialRequests = imageRequests;
  const keys = { ArrowRight: 39, ArrowLeft: 37, ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27 };
  const keyEvent = (key, type, autoRepeat = false) => call('Input.dispatchKeyEvent', {
    key, code: key, type, autoRepeat, windowsVirtualKeyCode: keys[key], nativeVirtualKeyCode: keys[key],
  });
  async function press(key) { await keyEvent(key, 'rawKeyDown'); await keyEvent(key, 'keyUp'); }
  await press('ArrowRight'); await press('ArrowRight');
  assert.equal(await evaluate(active), 'shelf:s0');
  const samples = [];
  for (const [direction, count] of [['ArrowDown',8],['ArrowUp',8]]) {
    for (let i = 0; i < count; i++) {
      await press(direction);
      await until(() => evaluate('tvRuns.length > ' + samples.length), 'destination artwork');
      samples.push(await evaluate('tvRuns.at(-1)'));
    }
  }
  await press('ArrowLeft'); await press('ArrowDown');
  const firstPoster = await evaluate(active);
  assert(firstPoster?.startsWith('item:'));
  await delay(100);
  await evaluate('keyRuns.length=0');
  for (let i = 0; i < 32; i++) { await press(i % 2 ? 'ArrowLeft' : 'ArrowRight'); await delay(75); }
  assert.equal(await evaluate(active), firstPoster);
  const posterKeys = await evaluate('keyRuns.slice()');
  assert.equal(posterKeys.length, 32);
  assert(posterKeys.every(k => k.changed));
  const summary = a => {
    const v = [...a].sort((l,r) => l-r);
    const pct = p => +v[Math.ceil(p*v.length)-1].toFixed(2);
    return { n:v.length, p50:pct(.5), p95:pct(.95), max:pct(1) };
  };
  const shelfStats = a => ({ commit:summary(a.map(s=>s.commit)), allLoaded:summary(a.map(s=>s.ready)), afterCommit:summary(a.map(s=>s.ready-s.commit)) });
  console.log(JSON.stringify({ chrome:await evaluate('navigator.userAgent'), cpu:Number(cpu), fixture:{shelves:shelves.length,items:media.length,jpegBytes:artwork.length,delayMs:100},
    coldReady,initialRequests,imageRequests,firstVisits:shelfStats(samples.slice(0,8)),revisits:shelfStats(samples.slice(8)),
    posterKeyHandler:summary(posterKeys.map(k=>k.handler)),posterKeyFrame:summary(posterKeys.map(k=>k.frame)),samples,posterKeys },null,2));
} finally {
  socket?.close();
  const closed = once(browser,'exit').catch(()=>{});
  if (browser.exitCode === null && browser.kill()) await closed;
  server.closeAllConnections(); server.close();
  await rm(profile,{recursive:true,force:true,maxRetries:8,retryDelay:150}).catch(()=>{});
}
