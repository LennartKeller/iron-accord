import { openTool } from './controls.ts';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { SAVE_KEY, type SavedGame } from '../../src/game/save.ts';
import { DEFAULT_MAP_ID, QUICK_MAP_ID, STARTER_MAPS } from '../../src/maps/catalogue.ts';

const squash = '2-player-squash-island';
const raw = (page: Page) => page.evaluate(key => localStorage.getItem(key)!, SAVE_KEY);
const saved = async (page: Page) => JSON.parse(await raw(page)) as SavedGame;

async function start(page: Page) {
  await page.goto('./');
  await expect(page.locator('#title')).toContainText('8-Bridge Isles');
  await expect(page.locator('#endturn')).toBeEnabled();
  await expect(page.locator('#saveIndicator')).toHaveText('Saved');
}

test('map links preview safely, even with one-shot commands, until Start is pressed', async ({ page }) => {
  await start(page);
  await page.locator('#endturn').click();
  const original = await raw(page);
  expect(JSON.parse(original).state.currentPlayerIndex).toBe(1);
  await page.goto('?map=' + squash + '&press=endturn&ai=all&fog=1');
  await expect(page.locator('#setupTitle')).toHaveText('Squash Island');
  await expect(page.locator('#setupWarning')).toContainText('still active');
  await page.locator('#setupCancel').click();
  await expect(page.locator('#title')).toContainText('8-Bridge Isles');
  expect(await raw(page)).toBe(original);
  await expect(page).toHaveURL(new RegExp('map=' + DEFAULT_MAP_ID + '$'));
  await page.goto('?map=' + squash);
  await page.locator('#setupStart').click();
  await expect(page.locator('#title')).toContainText('Squash Island');
  expect((await saved(page)).mapId).toBe(squash);
  const replacement = await raw(page);
  await page.reload();
  await expect(page.locator('#title')).toContainText('Squash Island');
  expect(await raw(page)).toBe(replacement);
});

test('browse and select the last map, combine filters and keep favourites', async ({ page }) => {
  await start(page);
  let previews = 0;
  page.on('request', request => { if (request.url().includes('/scenes/')) previews++; });
  await openTool(page, 'pick');
  const rows = page.locator('#list .map-choice');
  await expect(rows).toHaveCount(STARTER_MAPS.length);
  await expect(rows.first()).toContainText('Crosspaths');
  await expect(rows.first().locator('.map-preview--art')).toBeVisible();
  await page.locator('#search').fill('Whirl Peaks');
  await expect(page.locator('#allMaps')).toHaveAttribute('aria-pressed', 'true');
  await expect(rows).toHaveCount(1);
  await page.locator('#clearFilters').click();
  await page.locator('#recommended').click();
  await page.locator('#allMaps').click();
  await expect(rows).toHaveCount(570);
  await expect(rows.first().locator('.map-preview--ready')).toBeVisible();
  expect(previews).toBeLessThan(40);
  await expect(page.locator('#filterCount')).toHaveText('570 maps');
  const choices = await page.locator('#filterPlayers option').allTextContents();
  expect(choices).toEqual(expect.arrayContaining(['5', '7', '10', '14']));
  await page.locator('#filterToggle').click();
  await page.locator('#filterPlayers').selectOption('2');
  await expect(rows).toHaveCount(385);
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows.last()).toContainText('Whirl Peaks');
  await page.locator('#list .map-star').last().click();
  await rows.last().click();
  await expect(page.locator('#setupTitle')).toHaveText('Whirl Peaks');
  await page.locator('#setupCancel').click();
  await page.reload();
  await expect(page.locator('#title')).toContainText('8-Bridge Isles');
  await openTool(page, 'pick');
  await page.locator('#favourites').click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Whirl Peaks');
  await page.locator('#filterToggle').click();
  await page.locator('#naval').click();
  await expect(rows).toHaveCount(0);
  await page.locator('#clearFilters').click();
  await page.locator('#recommended').click();
  await expect(rows).toHaveCount(STARTER_MAPS.length);
  await expect(page.locator('#list')).toContainText('Four units apiece');
  await page.locator('#deployed').click();
  await page.locator('#filterLength').selectOption('short');
  await expect(page.locator('#list')).toContainText('Crosspaths');
  await page.locator('#naval').click();
  await expect(rows).toContainText('Coast Assault');
  for (const text of await rows.allTextContents()) expect(text).toContain('short · naval · deployed');
});

test('closing a loading replay and reopening it reuses a single script sandbox', async ({ page }) => {
  await start(page);
  await page.locator('#endturn').click();
  const original = await raw(page);
  const frames = await page.locator('iframe').count();
  let resume!: () => void;
  const delay = new Promise<void>(resolve => { resume = resolve; });
  let requests = 0;
  await page.route('**/scripts.json', async route => {
    requests++;
    await delay;
    await route.continue();
  });
  await openTool(page, 'libraryOpen');
  await page.locator('#replayOpen').click();
  await expect.poll(() => requests).toBe(1);
  await page.locator('#replayClose').click();
  await page.locator('#replayOpen').click();
  await expect(page.locator('#replayMessage')).toContainText('Loading');
  resume();
  await expect(page.locator('#replayCanvas')).toBeVisible();
  await page.locator('#nextOrder').click();
  await expect(page.locator('#replayDay')).toHaveText('Day 1 · P2');
  await expect(page.locator('iframe')).toHaveCount(frames + 1);
  expect(requests).toBe(1);
  expect(await raw(page)).toBe(original);
});

test('map alliances are the default, with an explicit free-for-all alternative', async ({ page }) => {
  await page.goto('?map=4-player-art-of-war-2vs2');
  await expect(page.locator('#title')).toContainText('Art of War 2vs2');
  expect((await saved(page)).state.players.map(p => p.team)).toEqual([0, 1, 1, 0]);
  await openTool(page, 'newgame');
  const teams = page.locator('#seatRows select[aria-label$="Team"]');
  const values = () => teams.evaluateAll(controls => controls.map(s => (s as HTMLSelectElement).value));
  expect(await values()).toEqual(['1', '2', '2', '1']);
  await page.locator('#freeForAll').click();
  expect(await values()).toEqual(['1', '2', '3', '4']);
  await page.locator('#mapTeams').click();
  expect(await values()).toEqual(['1', '2', '2', '1']);
  await page.locator('#freeForAll').click();
  await page.locator('#setupStart').click();
  await expect.poll(async () => (await saved(page)).state.players.map(p => p.team)).toEqual([0, 1, 2, 3]);
  await page.locator('#endturn').click();
  await expect(page.locator('#recipient')).toHaveText('Pass to Player 2');
  await page.reload();
  await expect(page.locator('#pass')).toBeVisible();
  await page.locator('#ready').click();
  await page.locator('#endturn').click();
  await expect(page.locator('#recipient')).toHaveText('Pass to Player 3');
});

test('changing to the quick preset from a live match still requires Start', async ({ page }) => {
  await start(page);
  await page.locator('#endturn').click();
  const before = await raw(page);
  await expect(page.locator('#quick')).toBeHidden();
  await openTool(page, 'newgame');
  await page.locator('#quickPreset').click();
  await expect(page.locator('#setupTitle')).toHaveText('Crosspaths');
  await expect(page.getByLabel('Player 2 Controller')).toHaveValue('ai');
  await expect(page.getByLabel('Player 2 Opponent')).toHaveValue('coordinated');
  await page.locator('#setupCancel').click();
  expect(await raw(page)).toBe(before);
  await openTool(page, 'newgame');
  await expect(page.getByLabel('Player 2 Controller')).toHaveValue('human');
  await page.locator('#quickPreset').click();
  await expect(page.locator('#setupTitle')).toHaveText('Crosspaths');
  await page.locator('#setupStart').click();
  await expect(page.locator('#title')).toContainText('Crosspaths');
  expect((await saved(page)).config.seats[1]).toMatchObject({ controller: 'ai', agent: 'coordinated' });
});

test('unequal map funds survive setup until explicitly replaced', async ({ page }) => {
  await page.goto('?map=tutorial-camp-tutorial-2&ui=setup');
  await expect(page.locator('#cfgMapFunds')).toBeChecked();
  await expect(page.locator('#cfgFunds')).toBeDisabled();
  await expect(page.locator('#mapFundsNote')).toHaveText('P1 · 6000 G / P2 · 0 G');
  await page.locator('#setupStart').click();
  await expect(page.locator('#endturn')).toBeEnabled();
  const initial = await saved(page);
  expect(initial.config.mapFunds).toBe(true);
  expect(initial.state.players[1].funds).toBe(0);
  await openTool(page, 'newgame');
  await page.locator('#cfgMapFunds').uncheck();
  await page.locator('#cfgFunds').fill('9000');
  await page.locator('#setupStart').click();
  await expect.poll(async () => (await saved(page)).state.players[1].funds).toBe(9000);
  expect((await saved(page)).state.players[0].funds).toBe(initial.state.players[0].funds + 3000);
});

test('shroud starts at affordable production, masks both maps and refocuses at handoff', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('?map=' + squash + '&ui=setup');
  await page.selectOption('#cfgFog', 'shroud');
  await page.locator('#setupStart').click();
  await expect(page.locator('#nextunit')).toHaveText('Base (6)');
  await expect(page.locator('#status')).toContainText('deploy your first unit');
  const overview = async () => page.locator('#minimap').evaluate((element, key) => {
    const canvas = element as HTMLCanvasElement;
    const context = canvas.getContext('2d')!;
    const { scene, state } = JSON.parse(localStorage.getItem(key)!) as SavedGame;
    const size = canvas.width / scene.width;
    const colors = (player: number) => scene.buildings.filter(b => b.owner === player)
      .map(b => [...context.getImageData((b.x + 0.5) * size, (b.y + 0.5) * size, 1, 1).data].slice(0, 3));
    const own = state.currentPlayerIndex;
    const stage = document.querySelector<HTMLCanvasElement>('#stage')!;
    const pixels = stage.getContext('2d')!.getImageData(0, 0, stage.width, stage.height).data;
    // Every opaque pixel between adjacent unexplored cells belongs to
    // the shroud palette. A sliver of terrain would make a full row light up.
    const shroud = new Set([0x19323f, 0x203b48, 0x2c4958, 0x47616c]);
    let opaque = 0, seam = 0, masked = 0;
    for (let y = 0; y < stage.height; y++) {
      let paint = 0;
      for (let x = 0; x < stage.width; x++) {
        const pos = (y * stage.width + x) * 4;
        if (!pixels[pos + 3]) continue;
        const color = (pixels[pos] << 16) | (pixels[pos + 1] << 8) | pixels[pos + 2];
        if (pixels[pos + 3] === 255 && shroud.has(color)) masked++;
        else paint++;
      }
      opaque += paint;
      if (paint > stage.width * 0.95) seam++;
    }
    return { unseen: colors(1 - own), own: colors(own), opaque, seam, masked };
  }, SAVE_KEY);
  const dark = [13, 17, 23];
  await expect.poll(async () => (await overview()).opaque).toBeGreaterThan(1000);
  const initial = await overview();
  expect(initial.masked).toBeGreaterThan(initial.opaque);
  expect(initial.seam).toBe(0);
  expect(initial.unseen).toEqual(Array(7).fill(dark));
  expect(initial.own.every(pixel => pixel[0] > 100)).toBe(true);
  await page.locator('#nextunit').click();
  await expect(page.locator('#menu')).toContainText('Gun boat');
  await expect(page.locator('.production-head')).toContainText('2 affordable');
  await expect(page.locator('.purchase:enabled')).toHaveCount(2);
  await expect(page.locator('.purchase:enabled').first()).toContainText('3,000 G left');
  const unaffordable = page.locator('.unaffordable .purchase');
  await expect(unaffordable.first()).toBeHidden();
  await page.locator('.unaffordable summary').click();
  await expect(unaffordable.first()).toBeDisabled();
  await expect(unaffordable.first()).toContainText('short');
  await page.locator('.unaffordable summary').click();
  await page.locator('#menu').getByRole('button', { name: /Gun boat/ }).click();
  await expect(page.locator('#endturn')).toBeEnabled();
  const purchase = (await saved(page)).history!.events[0];
  expect(purchase).toMatchObject({ deployed: 1, spent: 4000, action: { kind: 'build' } });
  await page.locator('#endturn').click();
  await page.locator('#ready').click();
  await expect(page.locator('#nextunit')).toHaveText('Base (6)');
  await expect.poll(async () => (await overview()).opaque).toBeGreaterThan(1000);
  expect((await overview()).unseen).toEqual(Array(7).fill(dark));
  await expect(page.locator('#minimap')).toBeVisible();
  await openTool(page, 'menuFit');
  await expect(page.locator('#minimap')).toBeHidden();
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(page.locator('#minimap')).toBeHidden();
  await page.locator('#zoomIn').click();
  await expect(page.locator('#minimap')).toBeVisible();
  await page.locator('#fit').click();
  await expect(page.locator('#minimap')).toBeHidden();
});

test('quick play, playback speeds and setup preferences survive reload', async ({ page }) => {
  // Hold the first move on screen while the user changes speed twice. A
  // four-unit turn can otherwise finish before the second tap reaches WebKit.
  await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') });
  await start(page);
  await page.locator('#quick').click();
  await expect(page.locator('#title')).toContainText('Crosspaths');
  const quick = await saved(page);
  expect(quick.mapId).toBe(QUICK_MAP_ID);
  expect(quick.config.seats[0].controller).toBe('human');
  expect(quick.config.seats[1]).toMatchObject({ controller: 'ai', agent: 'coordinated' });
  await page.clock.pauseAt(new Date('2026-01-01T10:01:00Z'));
  await page.locator('#endturn').click();
  const toggle = page.locator('#aiSpeed');
  await expect(toggle).toHaveText('AI · Normal');
  await toggle.click();
  await expect(toggle).toHaveText('AI · Fast');
  await toggle.click();
  await expect(toggle).toHaveText('AI · Instant');
  await page.clock.resume();
  await expect(page.locator('#endturn')).toBeEnabled();
  await expect(page.locator('#turn')).toContainText('Day 2');
  const dayTwo = await saved(page);
  expect(dayTwo.history!.events.length).toBeGreaterThan(2);
  await page.reload();
  await expect(page.locator('#title')).toContainText('Crosspaths');
  expect(await saved(page)).toEqual(dayTwo);
  await openTool(page, 'settings');
  await expect(page.locator('#optSpeed')).toHaveValue('Instant');
  await page.locator('#settingsClose').click();
  await openTool(page, 'newgame');
  await page.locator('#allHuman').click();
  await expect(page.locator('#passOption')).toBeVisible();
  await page.locator('#vsComputer').click();
  await expect(page.locator('#passOption')).toBeHidden();
  await page.getByLabel('Player 2 Opponent').selectOption('commanderwars');
  await page.selectOption('#cfgFog', 'war');
  await page.locator('#setupStart').click();
  await expect(page.locator('#turn')).toContainText('Day 1');
  await page.reload();
  await expect(page.locator('#title')).toContainText('Crosspaths');
  await openTool(page, 'newgame');
  await expect(page.locator('#cfgFog')).toHaveValue('war');
  await expect(page.getByLabel('Player 2 Opponent')).toHaveValue('commanderwars');
});

test('named copies, confirmations and JSON round trips leave other matches intact', async ({ page }) => {
  await start(page);
  await openTool(page, 'libraryOpen');
  const slots = page.locator('#saveList li');
  const first = slots.filter({ hasText: 'Opening' });
  await page.fill('#saveName', 'Opening');
  await page.locator('#saveCopy').click();
  await expect(first).toHaveCount(1);
  await page.locator('#libraryClose').click();
  await page.locator('#endturn').click();
  const before = await raw(page);
  await openTool(page, 'libraryOpen');
  await page.fill('#saveName', 'Second');
  await page.locator('#saveCopy').click();
  await expect(slots).toHaveCount(2);
  await slots.filter({ hasText: 'Second' }).getByText('Rename').click();
  await page.fill('#slotRename', 'Reserve');
  await page.locator('#slotAccept').click();
  const reserve = slots.filter({ hasText: 'Reserve' });
  await expect(reserve).toContainText('P2');
  await first.getByText('Update').click();
  await page.locator('#slotChoice').getByText('Cancel').click();
  await expect(first).toContainText('P1');
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#exportSave').click()]);
  expect(file.suggestedFilename()).toMatch(/\.save\.json$/);
  await page.setInputFiles('#importFile', {
    name: 'incompatible.json', mimeType: 'application/json',
    buffer: Buffer.from(before.replaceAll('INFANTRY', 'MISSING_UNIT')),
  });
  await expect(page.locator('#libraryNotice')).toContainText('Invalid');
  await expect(slots).toHaveCount(2);
  expect(await raw(page)).toBe(before);
  await first.getByText('Load').click();
  await page.locator('#slotAccept').click();
  await expect(page.locator('#library')).toBeHidden();
  expect((await saved(page)).state.currentPlayerIndex).toBe(0);
  await page.reload();
  await expect(page.locator('#title')).toContainText('8-Bridge Isles');
  const opening = await raw(page);
  await openTool(page, 'libraryOpen');
  await expect(slots).toHaveCount(2);
  await reserve.getByText('Update').click();
  await page.locator('#slotAccept').click();
  await expect(reserve).toContainText('P1');
  await reserve.getByText('Delete').click();
  await page.locator('#slotAccept').click();
  await expect(slots).toHaveCount(1);
  await page.setInputFiles('#importFile', { name: file.suggestedFilename(), mimeType: 'application/json',
    buffer: await readFile(await file.path()) });
  await expect(slots).toHaveCount(2);
  expect(await raw(page)).toBe(opening);
  await slots.filter({ hasText: 'P2' }).getByText('Load').click();
  await page.locator('#slotAccept').click();
  await expect(page.locator('#library')).toBeHidden();
  const loaded = await saved(page);
  expect(loaded.state).toEqual(JSON.parse(before).state);
  expect(loaded.history).toEqual(JSON.parse(before).history);
  expect(loaded.rngState).toBe(JSON.parse(before).rngState);
});

test('share an AI replay, change turns, scrub and play through without replacing a game', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await start(page);
  await page.locator('#quick').click();
  await expect(page.locator('#title')).toContainText('Crosspaths');
  await openTool(page, 'settings');
  await page.selectOption('#optSpeed', 'Instant');
  await page.locator('#settingsClose').click();
  await page.locator('#endturn').click();
  await expect(page.locator('#turn')).toContainText('Day 2');
  await expect(page.locator('#endturn')).toBeEnabled();
  const bytes = await raw(page);
  const count = JSON.parse(bytes).history.events.length;
  await openTool(page, 'libraryOpen');
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#exportReplay').click()]);
  expect(file.suggestedFilename()).toMatch(/\.replay\.json$/);
  const data = await readFile(await file.path());
  const replay = JSON.parse(data.toString());
  expect(replay.format).toBe('iron-accord-replay');
  expect(replay.battle.agentStates).toBeUndefined();
  expect(replay.battle.reports).toBeUndefined();
  await page.locator('#replayOpen').click();
  const canvas = page.locator('#replayCanvas');
  const seek = page.locator('#replaySeek');
  await expect(canvas).toBeVisible();
  await expect(page.locator('#replayView')).toBeDisabled();
  await expect(page.locator('#replayView')).toHaveValue('0');
  await expect(page.locator('#markers button, #momentsList button')).toHaveCount(0);
  await expect(seek).toHaveValue('0');
  await page.locator('#nextTurn').click();
  await expect(page.locator('#replayDay')).toHaveText('Day 1 · P2');
  await expect(seek).toHaveValue('1');
  await page.locator('#nextOrder').click();
  await expect(seek).toHaveValue('2');
  await page.locator('#prevOrder').click();
  await page.locator('#prevTurn').click();
  await expect(seek).toHaveValue('0');
  await page.selectOption('#replaySpeed', '8');
  await page.locator('#replayPlay').click();
  await expect(page.locator('#replayDay')).toHaveText('Day 2 · P1');
  await expect(seek).toHaveValue(String(count));
  await expect(page.locator('#replayPlay')).toHaveText('Play');
  await seek.fill('1');
  await expect(page.locator('#replayDay')).toHaveText('Day 1 · P2');
  await page.locator('#replayClose').click();
  await page.locator('#libraryClose').click();
  expect(await raw(page)).toBe(bytes);

  // A replay made on a different map is view-only.
  await page.goto('?new=1');
  await expect(page.locator('#title')).toContainText('8-Bridge Isles');
  const fresh = await raw(page);
  await openTool(page, 'libraryOpen');
  await page.setInputFiles('#importFile', { name: file.suggestedFilename(), mimeType: 'application/json', buffer: data });
  await expect(canvas).toBeVisible();
  await expect(page.locator('#replayTitle')).toContainText('Crosspaths');
  await seek.fill(String(count));
  await expect(page.locator('#replayDay')).toHaveText('Day 2 · P1');
  await page.locator('#replayClose').click();
  await expect(page.locator('#saveList li')).toHaveCount(0);
  expect(await raw(page)).toBe(fresh);
  expect(errors).toEqual([]);
});

test('low autosave quota preserves the position, and recording resumes from that point', async ({ page }) => {
  await start(page);
  await page.evaluate(key => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k === key && JSON.parse(v).history) throw new DOMException('Full', 'QuotaExceededError');
      setItem.call(this, k, v);
    };
  }, SAVE_KEY);
  await page.locator('#endturn').click();
  await expect(page.locator('#saveIndicator')).toHaveAttribute('data-state', 'limited');
  const limited = await saved(page);
  expect(limited.history).toBeUndefined();
  expect(limited.state.currentPlayerIndex).toBe(1);
  // An archive can still keep the whole recording.
  await openTool(page, 'libraryOpen');
  await page.locator('#saveCopy').click();
  await expect(page.locator('#saveList li')).toContainText('P2');
  await page.reload();
  await expect(page.locator('#title')).toContainText('8-Bridge Isles');
  expect((await saved(page)).state).toEqual(limited.state);
  await page.locator('#endturn').click();
  await expect(page.locator('#saveIndicator')).toHaveAttribute('data-state', 'ok');
  const resumed = await saved(page);
  expect(resumed.history?.partial).toBe(true);
  expect(resumed.history?.initial).toEqual(limited.state);
  expect(resumed.history?.events).toHaveLength(1);
  await openTool(page, 'libraryOpen');
  await page.locator('#replayOpen').click();
  await expect(page.locator('#replayOrder')).toHaveText('Start of recording');
  await expect(page.locator('#replayDay')).toHaveText('Day 1 · P2');
  await page.locator('#replayClose').click();
  await page.locator('#saveList li').getByText('Replay').click();
  await expect(page.locator('#replayDay')).toHaveText('Day 1 · P1');
  await expect(page.locator('#replayOrder')).toHaveText('Opening position');
});

test('an older tab can export its position but does not overwrite a newer autosave', async ({ page, context }) => {
  await start(page);
  const other = await context.newPage();
  await start(other);
  await other.locator('#quick').click();
  await expect(other.locator('#title')).toContainText('Crosspaths');
  const newer = await raw(other);
  await expect(page.locator('#saveIndicator')).toHaveAttribute('data-state', 'error');
  await page.locator('#endturn').click();
  await expect(page.locator('#turn')).toContainText('P2');
  expect(await raw(page)).toBe(newer);
  await openTool(page, 'libraryOpen');
  await expect(page.locator('#currentName')).toContainText('8-Bridge Isles');
  await expect(page.locator('#exportSave')).toBeVisible();
  expect(await raw(other)).toBe(newer);
});

test('AI playback speeds resolve the same seeded turn and luck sequence', async ({ page }) => {
  // The opponent is normally seeded randomly once per battle.
  await page.addInitScript(() => { Math.random = () => 0.25; });
  let baseline: SavedGame | undefined;
  for (const speed of ['Normal', 'Fast', 'Instant']) {
    await page.goto('?new=1');
    await page.locator('#quick').click();
    await expect(page.locator('#title')).toContainText('Crosspaths');
    await openTool(page, 'settings');
    await page.selectOption('#optSpeed', speed);
    await page.locator('#settingsClose').click();
    await page.locator('#endturn').click();
    await expect(page.locator('#turn')).toContainText('Day 2', { timeout: 20000 });
    await expect(page.locator('#endturn')).toBeEnabled();
    const after = await saved(page);
    if (!baseline) baseline = after;
    else {
      expect(after.history?.events).toEqual(baseline.history?.events);
      expect(after.state).toEqual(baseline.state);
      expect(after.rngState).toBe(baseline.rngState);
      expect(after.agentStates).toEqual(baseline.agentStates);
    }
  }
});
