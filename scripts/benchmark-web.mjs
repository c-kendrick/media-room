// node scripts/benchmark-web.mjs <dist> <Chrome> [phone|desktop] [normal|large] [data-delay-ms] [cold|reload]
// WEB_CPU overrides CPU throttling. WEB_FEATURES adds search, drawer and scroll checks.
// WEB_TRACE records a separate Chrome trace summary. Tracing changes the workload.
// Every scenario uses synthetic data, loopback URLs and a fresh Chromium profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { gzipSync } from 'node:zlib';

const [dist, chrome, viewport = 'phone', dataset = 'normal', wait = '100', cacheMode = 'cold'] = process.argv.slice(2);
assert(dist && chrome, 'Pass distribution directory and Chrome executable');
assert(['phone', 'desktop'].includes(viewport) && ['normal', 'large'].includes(dataset));
assert(['cold', 'reload'].includes(cacheMode));
assert(Number.isFinite(Number(wait)) && Number(wait) >= 0);
const mobile = viewport === 'phone';
const cpu = Number(process.env.WEB_CPU || (mobile ? 6 : 2));
assert(Number.isFinite(cpu) && cpu >= 1);
const mbps = mobile ? 8 : 40;
const shelfCount = dataset === 'large' ? 48 : 24;
const shelfSize = dataset === 'large' ? 70 : 42;
const width = mobile ? 390 : 1440;
const height = mobile ? 844 : 900;
const profile = await mkdtemp(path.join(os.tmpdir(), 'media-room-web-'));
const shelves = Array.from({ length: shelfCount }, (_, s) => ({
  shelf_id: 's' + s,
  name: 'Shelf ' + s,
  section: 'screen',
  position: s,
}));
const media = shelves.flatMap(({ shelf_id }, s) =>
  Array.from({ length: shelfSize }, (_, i) => ({
    item_id: s + '-' + i,
    title: 'Film ' + s + ' / ' + i,
    type: 'film',
    year: 2000 + (i % 25),
    format: 'DVD',
    creator: 'Director ' + i,
    description: 'A synthetic description for the Media Room benchmark.',
    genres: ['Drama', i % 2 ? 'Comedy' : 'Adventure'],
    star_rating: i % 6,
    lists: [shelf_id],
    list_positions: { [shelf_id]: i },
    poster_url: '/art/' + s + '-' + i + '.jpg',
  })),
);
const variants = [];
let imageRequests = 0;
let requestLog = [];
let artworkBytes = 0;
let dataRequests = 0;
const snapshot = gzipSync(JSON.stringify({media, mediaShelves:shelves}));
const assets = new Map();
const server = http.createServer(async (req,res) => {
  const url = new URL(req.url,'http://localhost');
  try {
    if (url.pathname === '/media-data.json') {
      dataRequests++;
      await delay(Number(wait));
      res.writeHead(200,{'Content-Type':'application/json','Content-Encoding':'gzip','Cache-Control':'no-cache'});
      res.end(snapshot);
    } else if (url.pathname.startsWith('/art/')) {
      const parts=url.pathname.match(/\d+/g).map(Number);
      const bytes=variants[(3*parts[0]+parts[1])%variants.length];
      imageRequests++;
      artworkBytes+=bytes.length;
      requestLog.push(url.pathname);
      await delay(80);
      res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'max-age=3600'});
      res.end(bytes);
    } else {
      const file=path.resolve(dist,'.'+decodeURIComponent(url.pathname)+(url.pathname.endsWith('/')?'index.html':''));
      if (!file.startsWith(path.resolve(dist)+path.sep)) throw new Error('Invalid path');
      let asset=assets.get(file);
      if (!asset) {
        const ext=path.extname(file);
        const types={'.js':'text/javascript','.css':'text/css','.html':'text/html','.woff2':'font/woff2','.json':'application/json'};
        const bytes=await readFile(file);
        const headers={'Content-Type':types[ext] || 'application/octet-stream','Cache-Control': /[\\\\/]assets[\\\\/]/.test(file)?'max-age=3600':'no-cache'};
        if (['.js','.css','.html'].includes(ext)) headers['Content-Encoding']='gzip';
        asset={headers,bytes:headers['Content-Encoding']?gzipSync(bytes):bytes};
        assets.set(file,asset);
      }
      res.writeHead(200,asset.headers);
      res.end(asset.bytes);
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

  await call('Network.enable');
  await call('Network.setBlockedURLs', { urls: ['https://*'] });
  await call('Network.setBypassServiceWorker', { bypass: true });
  await call('Network.emulateNetworkConditions', {
    offline: false, latency: mobile ? 90 : 30, downloadThroughput: mbps*125000,
    uploadThroughput: mbps*62500, connectionType: 'wifi',
  });
  await call('Emulation.setDeviceMetricsOverride',{ width,height,deviceScaleFactor:1,mobile });
  await call('Emulation.setCPUThrottlingRate',{ rate:cpu });
  await call('Page.enable');
  await call('Page.addScriptToEvaluateOnNewDocument',{source:`
    window.observation = { skeleton: [], longTasks: [], lcp: 0, cls: 0 };
    for (const [type, accept] of [
      ['longtask', entry => observation.longTasks.push([entry.startTime,entry.duration])],
      ['largest-contentful-paint', entry => { observation.lcp = entry.startTime; }],
      ['layout-shift', entry => { if (!entry.hadRecentInput) observation.cls += entry.value; }],
    ]) {
      new PerformanceObserver(list => list.getEntries().forEach(accept)).observe({type,buffered:true});
    }
    let seenStage = '';
    let visible = [];
    const start = performance.now();
    function sample() {
      const now = performance.now();
      const stage = document.querySelector('.initial-skeleton.is-detailed') ? 'detailed'
        : document.querySelector('.initial-skeleton') ? 'skeleton'
        : document.querySelector('.opening-screen') ? 'brand' : '';
      if (stage !== seenStage) observation.skeleton.push([stage,now]);
      seenStage = stage;
      const shelf = document.querySelector('.media-shelf');
      if (shelf && observation.usable == null) observation.usable = now;
      if (shelf && !visible.length) {
        if (shelf.getBoundingClientRect().top >= innerHeight || !shelf.querySelector('img')?.getBoundingClientRect().height
          || shelf.querySelector('img')?.getBoundingClientRect().top >= innerHeight) {
          if (!observation.scrollToShelf) {
            shelf.scrollIntoView({block:'start', behavior:'instant'});
            observation.scrollToShelf = now;
          }
        }
        visible = [...shelf.querySelectorAll('.media-card-open img')].filter(img => {
          const box = img.getBoundingClientRect();
          const crop = img.closest('.poster-track')?.getBoundingClientRect();
          return box.width && box.height && box.left < Math.min(innerWidth,crop?.right ?? innerWidth)
            && box.right > Math.max(0,crop?.left ?? 0) && box.top < innerHeight && box.bottom > 0;
        });
        if (visible.length) observation.visible = visible.length;
      }
      if(visible.length) {
        const ready=visible.filter(img=>img.complete && img.naturalWidth).length;
        if(ready && observation.firstPoster==null) observation.firstPoster=now;
        if(ready===visible.length && observation.allPosters==null) observation.allPosters=now;
      }
      if(!observation.allPosters && now-start<90000) requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  `});
  await call('Performance.enable');
  const trace = [];
  let traceStop;
  let traceDone;
  if (process.env.WEB_TRACE) {
    traceDone = new Promise(resolve => {traceStop = resolve;});
    socket.addEventListener('message', event => {
      const {method,params} = JSON.parse(event.data);
      if (method === 'Tracing.tracingComplete') traceStop();
      if (method === 'Tracing.dataCollected') {
        for (const x of params.value) {
          if (x.ph==='M' || (x.ph==='X' && x.dur>=1000)) trace.push(x);
        }
      }
    });
    await call('Tracing.start',{categories:'toplevel,devtools.timeline,v8,blink.user_timing'});
  }
  const navigate = () => call('Page.navigate',{url:base+'/'});
  await navigate();
  if (cacheMode === 'reload') {
    await until(()=>evaluate('window.observation?.allPosters'), 'warmup artwork', 90000);
    await delay(350);
    await call('Page.navigate',{url:'about:blank'});
    await until(()=>evaluate('location.href === "about:blank"'), 'blank page');
    imageRequests=artworkBytes=dataRequests=0;
    requestLog=[];
    await navigate();
  }
  try {
    await until(()=>evaluate('window.observation?.allPosters'), 'all opening artwork', 90000);
  } catch (err) {
    console.error(await evaluate(`({observation:window.observation,body:document.body.innerText.slice(0,300), images:[...document.querySelectorAll(".media-shelf img")].slice(0,10).map(x=>[x.getAttribute("src"),x.naturalWidth])})`));
    console.error({imageRequests,dataRequests});
    throw err;
  }
  await delay(550);
  const state = await evaluate(`({
    ...observation, width:innerWidth, scroll:document.documentElement.scrollWidth,
    firstPaint:performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
    navigation:performance.getEntriesByType('navigation')[0]?.toJSON(),
    resources:performance.getEntriesByType('resource').filter(x=>x.name.includes('/art/') || x.name.includes('/assets/') || x.name.includes('media-data.json')).map(x=>({file:new URL(x.name).pathname,start:x.startTime,end:x.responseEnd,size:x.transferSize})),
    cards:document.querySelectorAll('.media-card-open').length,
    artworkLayout:[...document.querySelector('.media-shelf').querySelectorAll('.media-card-open img')].slice(0,14).map(img=>{
      const {x,y,width,height}=img.getBoundingClientRect();
      return [x,y,width,height];
    }),
    wraps:[...document.querySelectorAll('.media-shelf')].slice(0,3).map(shelf=>shelf.classList.contains('uniform-reaction-wrap')),
  })`);
  assert(state.cards > 0 && state.scroll <= state.width + 1);
  const renderReady = Object.fromEntries((await call('Performance.getMetrics')).metrics.map(({name,value})=>[name,value]));
  await call('Runtime.evaluate',{expression:'document.querySelector(".media-card-open").click()'});
  await until(()=>evaluate('!!document.querySelector(".media-drawer")'), 'drawer');
  if (process.env.WEB_FEATURES) {
    await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await until(()=>evaluate('!document.querySelector(".media-drawer")'), 'close drawer');
  }
  const renderer = Object.fromEntries((await call('Performance.getMetrics')).metrics.map(({name,value})=>[name,value]));
  if (process.env.WEB_FEATURES) {
    await evaluate(`(() => {
      const input = document.querySelector('.media-search input');
      input.focus();
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
      set.call(input,'Director 41');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await until(()=>evaluate('document.querySelectorAll(".media-search-results .media-card-open").length === '+shelfCount), 'search by creator', 60000);
    await evaluate('document.querySelector(".clear-media-filters").click()');
    await until(()=>evaluate('document.querySelectorAll(".media-shelf").length === '+shelfCount), 'all shelves after clearing search', 60000);
    const step = await evaluate(`(async()=>{
      const shelf=document.querySelector(".media-shelf");
      const track=shelf.querySelector(".poster-track");
      const segment=track.querySelectorAll(".poster-segment")[2];
      track.scrollTo({left:segment.offsetLeft-track.firstElementChild.offsetLeft,behavior:"instant"});
      for(let i=0;i<180;i++){
        await new Promise(requestAnimationFrame);
        const button=segment.querySelector(".media-card-open");
        if(!button||track.scrollLeft<segment.offsetLeft-track.firstElementChild.offsetLeft-5)continue;
        return {scroll:track.scrollLeft, title:button.closest(".media-card").innerText};
      }
      throw new Error('Third poster set not reachable');
    })()`);
    assert(step.scroll > 0 && step.title.includes('Film 0 / 28'), 'horizontal browsing reaches the third set');
    const lastShelf = 'document.querySelector("#shelf-s' + (shelfCount - 1) + '")';
    await evaluate(`${lastShelf}.scrollIntoView({block:'start',behavior:'instant'})`);
    const reaction = `${lastShelf}.querySelector('.reaction-controls')`;
    await evaluate(`${reaction}.style.minWidth='1000px'`);
    await until(()=>evaluate(`${lastShelf}.classList.contains('uniform-reaction-wrap')`), 'wrap at distant shelf');
    await evaluate(`${reaction}.style.removeProperty('min-width')`);
    await until(()=>evaluate(`!${lastShelf}.classList.contains('uniform-reaction-wrap')`), 'unwrap after controls shrink');

  }
  let traceSummary;
  if (traceDone) {
    await call('Tracing.end');
    await traceDone;
    const threads=new Map(trace.filter(x=>x.name==='thread_name').map(x=>[x.tid,x.args.name]));
    const work=trace.filter(x=>x.dur && threads.get(x.tid)==='CrRendererMain');
    traceSummary={
      longest: work.toSorted((a,b)=>b.dur-a.dur).slice(0,20).map(x=>[x.name,x.dur/1000,x.args?.beginData?.stackTrace?.slice(0,3)]),
      totals:Object.fromEntries(['Layout','UpdateLayoutTree','FunctionCall','V8.GCFinalizeMC'].map(name=>[name,work.filter(x=>x.name===name).reduce((n,x)=>n+x.dur/1000,0)])),
    };
  }
  console.log(JSON.stringify({viewport,dataset,wait:Number(wait),cacheMode,traceSummary,cpu,mbps,width,height,items:media.length,artworkBytes,imageRequests,dataRequests,requestLog,renderReady,renderer,...state}));
} finally {
  socket?.close();
  const closed = once(browser, 'exit').catch(() => {});
  if (browser.exitCode === null && browser.kill()) await closed;
  server.closeAllConnections();
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }).catch(() => {});
}
