import { openTool } from './controls.ts';
import { expect, test as base } from '@playwright/test';
import { preview } from 'vite';
import { SAVE_KEY, type SavedGame } from '../../src/game/save.ts';
import { DEFAULT_MAP_ID, STARTER_MAPS, QUICK_MAP_ID } from '../../src/maps/catalogue.ts';

// A disposable origin lets us turn the server off completely. WebKit's
// simulated offline switch can abort navigation before the worker runs.
const test = base.extend<{ origin: { url: string; disconnect: () => void } }>({
  origin: async ({ baseURL }, use) => {
    const server = await preview({
      configFile: false, base: new URL(baseURL!).pathname,
      preview: { host: '127.0.0.1', port: 0, headers: { 'Cache-Control': 'no-store' } },
    });
    const disconnect = () => {
      if (!server.httpServer.listening) return;
      server.httpServer.close();
      if ('closeAllConnections' in server.httpServer) server.httpServer.closeAllConnections();
    };
    try { await use({ url: server.resolvedUrls!.local[0], disconnect }); }
    finally { disconnect(); }
  },
});
test.use({ serviceWorkers: 'allow' });

test('first installation can relaunch, play and resume offline without touching other caches', async ({ context, page, browserName, origin }) => {
  const baseURL = origin.url;
  // Seed the origin before the application registers its worker.
  await page.goto(baseURL + 'manifest.webmanifest');
  await page.evaluate(async url => {
    await caches.open('another-app');
    await caches.open('iron-accord:' + url + ':old');
    await caches.open('iron-accord:' + location.origin + '/other/:old');
  }, baseURL);
  await page.goto(baseURL);
  await expect(page.locator('#endturn')).toBeVisible();
  await expect(page.locator('#endturn')).toBeEnabled();
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await expect(page.locator('#offlineStatus')).toContainText('Ready offline');
  const install = await page.evaluate(async () => {
    const manifest = document.querySelector<HTMLLinkElement>('link[rel=manifest]')!.href;
    const appleIcon = document.querySelector<HTMLLinkElement>('link[rel=apple-touch-icon]')!.href;
    const data = await (await fetch(manifest)).json();
    return { manifest, appleIcon, start: new URL(data.start_url, manifest).href,
      scope: new URL(data.scope, manifest).href, icons: data.icons.map((icon: {src: string}) => new URL(icon.src, manifest).href) };
  });
  expect(install.start).toBe(baseURL);
  expect(install.scope).toBe(baseURL);
  const assets = await page.evaluate(async () => {
    const keys = await caches.keys();
    const cache = await caches.open(keys.find(k => k.startsWith('iron-accord:' + new URL('.', location.href).href + ':'))!);
    return { keys, urls: (await cache.keys()).map(request => request.url) };
  });
  expect(assets.keys).toContain('another-app');
  expect(assets.keys).toContain('iron-accord:' + new URL(baseURL).origin + '/other/:old');
  expect(assets.keys).not.toContain('iron-accord:' + baseURL + ':old');
  for (const url of [install.manifest, install.appleIcon, ...install.icons]) expect(assets.urls).toContain(url);
  for (const suffix of [/assets\/.*\.js$/, /assets\/.*\.css$/, /colortables\/palette_clear~2bawds.png$/]) {
    expect(assets.urls.some(url => suffix.test(url))).toBe(true);
  }
  for (const id of STARTER_MAPS) expect(assets.urls).toContain(new URL(`scenes/${id}.json`, baseURL).href);
  await page.evaluate(key => localStorage.removeItem(key), SAVE_KEY);
  await page.close();
  origin.disconnect();
  const next = await context.newPage();
  if (browserName === 'chromium') {
    const cdp = await context.newCDPSession(next);
    await cdp.send('Network.clearBrowserCache');
  }
  const errors: string[] = [];
  next.on('pageerror', error => errors.push(error.message));
  next.on('requestfailed', request => errors.push(request.url()));
  await next.goto(install.start);
  await expect(next.locator('#endturn')).toBeVisible();
  await expect(next.locator('#endturn')).toBeEnabled();
  const save = () => next.evaluate(key => JSON.parse(localStorage.getItem(key)!) as SavedGame, SAVE_KEY);
  expect((await save()).mapId).toBe(DEFAULT_MAP_ID);
  await openTool(next, 'pick');
  await expect(next.locator('#list .map-choice')).toHaveCount(STARTER_MAPS.length);
  await expect(next.locator('#list .map-choice').first().locator('.map-preview--art')).toBeVisible();
  await next.locator('#close').click();
  await next.locator('#endturn').click();
  await expect.poll(async () => (await save()).state.currentPlayerIndex).toBe(1);
  const before = await save();
  await next.reload();
  await expect(next.locator('#endturn')).toBeVisible();
  await expect(next.locator('#endturn')).toBeEnabled();
  expect((await save()).state).toEqual(before.state);
  await openTool(next, 'libraryOpen');
  await next.locator('#replayOpen').click();
  await next.locator('#nextOrder').click();
  await expect(next.locator('#replayDay')).toHaveText('Day 1 · P2');
  await next.locator('#replayClose').click();
  await next.locator('#libraryClose').click();
  // An uncached link must not break an offline launch or replace the match.
  await next.goto(baseURL + '?map=14-player-7vs7-game');
  await expect(next.locator('#status')).toContainText('unavailable offline');
  expect((await save()).state).toEqual(before.state);
  await next.goto(baseURL + '?new=1');
  await next.locator('#quick').click();
  await expect(next.locator('#title')).toContainText('Crosspaths');
  expect((await save()).mapId).toBe(QUICK_MAP_ID);
  expect(errors).toEqual([]);
});
