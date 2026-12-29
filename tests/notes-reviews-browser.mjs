// Use MEDIA_ROOM_CHROMIUM for system Chromium and MEDIA_ROOM_NOTES_SCREENSHOTS to capture evidence.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const origin = 'http://127.0.0.1:4177';
const fixtureUrl = origin + '/notes-reviews-fixture.html';
const screenshots = process.env.MEDIA_ROOM_NOTES_SCREENSHOTS;
const title = 'The Rain Map';
const firstNote = 'The rainy harbour scenes are beautifully paced.';
const spoiler = 'The lighthouse keeper is the mapmaker.';
const poster = '/notes-reviews-poster.svg';
const inventory = [
  { id: 'film', title, type: 'film', poster_url: origin + poster, year: 2025,
    director: 'Elin Reed', runtime: 101, format: 'Blu-ray', genres: ['Mystery', 'Drama'],
    description: 'A surveyor arrives in a harbour town where the tide has a different story every morning.',
  },
  { id: 'series', title: 'Signal Station', type: 'television', year: 2024 },
  { id: 'book', title: 'Ink Observatory', type: 'book', year: 2023, notes: 'An existing note about the illustrations.' },
  { id: 'game', title: 'Starlight Courier', type: 'game', year: 2026 },
];
const fixtureHtml = `<!doctype html><html lang="en"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <div id="root"></div><script type="module" src="/tests/notes-reviews-fixture.jsx"></script></html>`;
const posterSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="540" viewBox="0 0 360 540">
  <defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#0d2330"/><stop offset="1" stop-color="#465e67"/></linearGradient></defs>
  <path fill="url(#sky)" d="M0 0h360v540H0z"/><circle cx="229" cy="286" r="49" fill="#deb180" opacity=".8"/>
  <path fill="#283f49" d="M0 362l56-38 44 15 29-13 47 28 54-23 49 12 81-35v232H0z"/>
  <path fill="#182e38" d="M0 408l69-41 56 12 44-12 73 33 61-25 57 7v158H0z"/>
  <path fill="#edd1a7" d="M221 343l3-51h11l4 51z"/><path fill="#142b38" d="M219 296h20v-7h-20zm1-9 9-8 9 8z"/>
  <path fill="#c9a77a" opacity=".34" d="M235 292l125-28v37z"/>
  <g stroke="#ced7cc" opacity=".25"><path d="M42 182l-15 34m61-46-17 40m52-57-18 43m53-10-23 51m83-69-17 47m99-59-23 55m-244 37-14 37m76-29-20 49m53-65-18 41m206-34-19 45"/><path d="M70 424h75m130 0h24m-32 21h66m-194 5h74m-153-9h35m-67 30h79m134 0h59"/></g>
  <text x="180" y="92" text-anchor="middle" fill="#ead8b9" font-family="Georgia,serif" font-size="16" letter-spacing="8">THE</text>
  <text x="180" y="138" text-anchor="middle" fill="#f5e6cc" font-family="Georgia,serif" font-size="43" letter-spacing="4">RAIN MAP</text>
  <text x="180" y="505" text-anchor="middle" fill="#d8c2a1" font-family="Georgia,serif" font-size="13" letter-spacing="4">A FILM BY ELIN REED</text>
</svg>`;

const server = await createServer({
  server: { host: '127.0.0.1', port: 4177, strictPort: true },
  plugins: [{
    name: 'notes-reviews-browser-fixture',
    enforce: 'pre',
    transform(code, id) {
      if (id.endsWith('/src/App.jsx')) return code + '\nexport { Button, MediaDrawer, ProgressivePoster };';
    },
    configureServer(vite) {
      vite.middlewares.use(async (request, response, next) => {
        const path = new URL(request.url, origin).pathname;
        if (path === poster) {
          response.setHeader('Content-Type', 'image/svg+xml');
          return response.end(posterSvg);
        }
        if (path !== '/notes-reviews-fixture.html') return next();
        response.setHeader('Content-Type', 'text/html');
        response.end(await vite.transformIndexHtml(path, fixtureHtml));
      });
    },
  }],
});

await server.listen();
if (screenshots) await mkdir(screenshots, { recursive: true });
try {
  const browser = await chromium.launch({ executablePath: process.env.MEDIA_ROOM_CHROMIUM });
  try {
    for (const [device, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
      const context = await browser.newContext({
        viewport: { width, height }, isMobile: device === 'mobile',
        hasTouch: device === 'mobile', reducedMotion: 'reduce', deviceScaleFactor: 1,
      });
      const media = new Map(inventory.map((entry) => [entry.id, { ...entry, notes: entry.notes ?? null, notes_spoiler: false }]));
      const activity = new Map();
      const errors = [];
      let rejectNextSave = false;
      let live = false;
      await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin === origin) return route.continue();
        if (!url.pathname.startsWith('/rest/v1/rpc/')) return route.abort();
        const rpc = url.pathname.split('/').at(-1);
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'POST',
          'access-control-allow-headers': 'apikey, authorization, content-type, cache-control',
        } });
        const args = route.request().postDataJSON();
        const isAdmin = route.request().headers().authorization?.endsWith('.admin');
        const fulfill = (json, status = 200) => route.fulfill({ status, json, headers: { 'access-control-allow-origin': '*' } });

        if (rpc === 'get_home_features') return fulfill({ admin: isAdmin, live: { notes_reviews: live, club_activity: true } });
        if (rpc === 'load_effective_media_details') return fulfill(media.get(args.target_media_item_id));
        if (rpc === 'get_club_activity') return fulfill(live || (isAdmin && args.notes_preview) ? [...activity.values()] : []);
        if (rpc === 'load_media_social') {
          const item = media.get(args.target_media_item_id);
          return fulfill({ average_rating: 4.5, love_count: 2, priority_count: 1, activity: [
            { id: 'mara', display_name: 'Mara Vale', username: 'mara', rating: 4.5, notes: item.notes, notes_spoiler: item.notes_spoiler },
          ] });
        }
        if (rpc === 'save_media_item_with_note') {
          assert.equal(isAdmin, true);
          assert.equal(args.notes_preview, true);
          if (rejectNextSave) {
            rejectNextSave = false;
            return fulfill({ message: 'Fictional request failure' }, 503);
          }
          const prior = media.get(args.target_media_item_id);
          const item = { ...prior, ...args.changes };
          if (!item.notes) item.notes_spoiler = false;
          if (!prior.notes && item.notes && !activity.has(item.id)) activity.set(item.id, {
            id: 'activity-' + item.id, actor_id: 'mara', member_name: 'Mara Vale', activity_type: 'note_added',
            occurred_on: '2026-12-24', recorded_at: '2026-12-24T01:00:00Z',
            media: { id: item.id, title: item.title, type: item.type, poster_url: item.poster_url },
          });
          media.set(item.id, item);
          return fulfill({ item });
        }
        errors.push('Unexpected request to ' + rpc);
        return fulfill({ message: 'Unexpected fixture request' }, 400);
      });
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(error.message));
      const button = (name) => page.getByRole('button', { name, exact: true });
      const noteDialog = page.getByRole('dialog', { name: 'Notes' });
      const textarea = noteDialog.getByPlaceholder('Notes, thoughts & reviews');
      const capture = async (name) => {
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        if (!screenshots) return;
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: join(screenshots, `${device}-${name}.png`), animations: 'disabled' });
      };
      const open = (name) => button('Open ' + name).click();
      const close = async () => {
        if (device === 'mobile') await page.keyboard.press('Escape');
        else await button('Close media details').click();
        await page.locator('.media-drawer').waitFor({ state: 'hidden' });
      };

      try {
        page.setDefaultTimeout(10_000);
        await page.goto(fixtureUrl);
        await button('Features').waitFor();
        await open(title);
        await page.getByRole('heading', { name: title, exact: true }).waitFor();
        assert.equal(await button('Add a note').count(), 0);
        await close();

        await button('Features').click();
        const feature = page.getByRole('region', { name: 'Notes & Reviews' });
        await feature.getByText('Disabled', { exact: true }).waitFor();
        await feature.getByRole('checkbox', { name: 'Preview Notes & Reviews' }).check();
        await feature.getByText('Admin Preview', { exact: true }).waitFor();
        await button('Back to account').click();

        await open(title);
        await button('Add a note').waitFor();
        await button('Social').waitFor();
        await button('Log Item').waitFor();
        await button('Add a note').scrollIntoViewIfNeeded();
        await capture('01-item-drawer');
        await button('Add a note').click();
        assert.equal(await textarea.inputValue(), '');
        await capture('02-empty-editor');
        await textarea.fill(firstNote);
        rejectNextSave = true;
        await noteDialog.getByRole('button', { name: 'Save note' }).click();
        await noteDialog.getByRole('alert').waitFor();
        assert.equal(await textarea.inputValue(), firstNote);
        await noteDialog.getByRole('button', { name: 'Save note' }).click();

        await button('Notes').click();
        assert.equal(await textarea.inputValue(), firstNote);
        await capture('03-existing-note-editor');
        await page.keyboard.press('Escape');
        await noteDialog.waitFor({ state: 'hidden' });
        await button('Edit').click();
        const edit = page.locator('.media-edit-dialog').filter({ has: page.getByRole('heading', { name: 'Edit ' + title }) });
        assert.equal(await edit.getByRole('textbox', { name: 'Notes' }).inputValue(), firstNote);
        await edit.getByRole('textbox', { name: 'Notes' }).fill(spoiler);
        await edit.getByRole('checkbox', { name: 'This note contains spoilers' }).check();
        await edit.getByRole('button', { name: 'Save Changes' }).click();
        await edit.waitFor({ state: 'hidden' });
        await button('Reveal spoiler').waitFor();
        assert.equal(await page.getByText(spoiler, { exact: true }).count(), 0);
        await capture('04-hidden-spoiler');
        await button('Reveal spoiler').click();
        await page.getByText(spoiler, { exact: true }).waitFor();
        await capture('05-revealed-spoiler');

        await page.reload();
        await open(title);
        await button('Reveal spoiler').waitFor();
        assert.equal(await page.getByText(spoiler, { exact: true }).count(), 0);
        await button('Notes').click();
        assert.equal(await textarea.count(), 0);
        await noteDialog.getByRole('button', { name: 'Reveal spoiler' }).click();
        assert.equal(await textarea.inputValue(), spoiler);
        await noteDialog.getByRole('button', { name: 'Cancel' }).click();
        await button('Social').click();
        const social = page.locator('.item-social-entry');
        await social.getByRole('button', { name: 'Reveal spoiler' }).waitFor();
        assert.equal(await social.getByText(spoiler, { exact: true }).count(), 0);
        await social.getByRole('button', { name: 'Reveal spoiler' }).click();
        await social.getByText(spoiler, { exact: true }).waitFor();
        if (device === 'mobile') await page.keyboard.press('Escape');
        else await button('Back to item').click();
        await close();

        const feed = page.getByRole('region', { name: 'Club activity feed' });
        const added = feed.getByRole('button', { name: /The Rain Map.*Mara Vale.*Added a note/ });
        await added.waitFor();
        assert.equal(await added.count(), 1);
        assert.equal(await feed.getByText(spoiler, { exact: true }).count(), 0);
        await added.scrollIntoViewIfNeeded();
        await capture('06-club-activity');
        await added.click();
        await button('Reveal spoiler').waitFor();
        await close();

        for (const { id, title: entryTitle, notes: existing } of inventory.slice(1)) {
          await open(entryTitle);
          await button(existing ? 'Notes' : 'Add a note').click();
          assert.equal(await textarea.inputValue(), existing ?? '');
          await textarea.fill('Fictional note for ' + entryTitle);
          await noteDialog.getByRole('button', { name: 'Save note' }).click();
          await noteDialog.waitFor({ state: 'hidden' });
          assert.equal(media.get(id).notes, 'Fictional note for ' + entryTitle);
          assert.equal(activity.has(id), !existing);
          await close();
        }

        const reader = await context.newPage();
        reader.setDefaultTimeout(10_000);
        reader.on('pageerror', (error) => errors.push(error.message));
        const readerButton = (name) => reader.getByRole('button', { name, exact: true });
        await reader.goto(fixtureUrl + '?member');
        await readerButton('Open ' + title).click();
        await readerButton('Reveal spoiler').waitFor();
        assert.equal(await readerButton('Notes').count(), 0);
        assert.equal(await readerButton('Edit').count(), 0);
        assert.equal(await reader.getByText('Mara Vale · Added a note').count(), 0);

        live = true;
        await reader.reload();
        await readerButton('Open ' + title).click();
        await readerButton('Notes').click();
        const readOnlyNotes = reader.getByRole('dialog', { name: 'Notes' });
        assert.equal(await readOnlyNotes.getByRole('textbox').count(), 0);
        await readOnlyNotes.getByRole('button', { name: 'Reveal spoiler' }).click();
        await readOnlyNotes.getByText(spoiler, { exact: true }).waitFor();
        assert.equal(await readOnlyNotes.getByRole('button', { name: 'Save note' }).count(), 0);
        assert.deepEqual(errors, []);
        console.log(`Notes, Social and Club Activity verified at ${width}×${height}`);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
