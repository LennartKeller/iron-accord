import { expect, test, type Page } from '@playwright/test';
import type { Scene } from '../../src/maps/scene.ts';
import { SAVE_KEY, type SavedGame } from '../../src/game/save.ts';

const mapId = 'pre-deployed-8-bridge-isles';

async function battlefield(page: Page, configure?: (scene: Scene) => void) {
  // Keep real palettes and sprite assets while making tactics deterministic.
  await page.route(`**/scenes/${mapId}.json`, async route => {
    const response = await route.fetch();
    const original = await response.json() as Scene;
    const plains = original.terrainIds.indexOf('PLAINS');
    const layers = original.tileSprites[original.terrain.flat().indexOf(plains)];
    expect(layers?.length).toBeGreaterThan(0);
    const scene: Scene = {
      ...original, name: 'Browser regression battlefield', width: 9, height: 7,
      players: original.players.slice(0, 2), terrainIds: ['PLAINS'], terrainDetails: undefined,
      terrain: Array.from({ length: 7 }, () => Array(9).fill(0)),
      tileSprites: Array.from({ length: 63 }, () => layers), buildings: [],
      units: [
        { x: 1, y: 3, id: 'INFANTRY', owner: 0, hp: 10, sprites: [] },
        { x: 3, y: 3, id: 'INFANTRY', owner: 0, hp: 10, sprites: [] },
        { x: 5, y: 3, id: 'INFANTRY', owner: 1, hp: 10, sprites: [] },
      ],
    };
    configure?.(scene);
    await route.fulfill({ response, json: scene });
  });
}

test.beforeEach(async ({ page }) => { await battlefield(page); });

async function openGame(page: Page) {
  await page.goto(`?map=${mapId}`);
  await expect(page.locator('#title')).toContainText('Browser regression battlefield');
  await expect(page.locator('#endturn')).toBeEnabled();
}

async function startGame(page: Page) {
  await page.locator('#newgame').click();
  await expect(page.locator('#setup')).toBeVisible();
  await page.locator('#setupStart').click();
  await expect(page.locator('#setup')).not.toBeVisible();
  await expect(page.locator('#endturn')).toBeEnabled();
  await expect(page.locator('#saveIndicator')).toHaveText('Saved');
}

async function tapTile(page: Page, x: number, y: number, width = 9, height = 7) {
  const point = await page.locator('#stage').evaluate((canvas, tile) => {
    const rect = canvas.getBoundingClientRect();
    // The board is fitted to the band between the two bars, not the whole canvas.
    const top = document.querySelector('.bar--top')!.getBoundingClientRect().bottom;
    const bottom = window.innerHeight - document.querySelector('.bar--bottom')!.getBoundingClientRect().top;
    const band = rect.height - top - bottom;
    const w = tile.width * 16, h = tile.height * 16;
    const scale = Math.max(2.5, Math.min((rect.width - 24) / w, (band - 24) / h, 12));
    return { x: rect.left + rect.width / 2 + ((tile.x + 0.5) * 16 - w / 2) * scale,
      y: rect.top + top + band / 2 + ((tile.y + 0.5) * 16 - h / 2) * scale };
  }, { x, y, width, height });
  if (test.info().project.name === 'mobile') await page.touchscreen.tap(point.x, point.y);
  else await page.mouse.click(point.x, point.y);
  return point;
}

async function savedGame(page: Page): Promise<SavedGame> {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key)!), SAVE_KEY);
}

test('start, move, preview, fire, and resume the committed match', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await openGame(page);
  await startGame(page);
  await expect(page.locator('#nextunit')).toHaveText('Next (2)');

  await tapTile(page, 1, 3);
  await expect(page.locator('.tactical-name')).toHaveText('Infantry');
  await tapTile(page, 2, 3);
  await page.locator('#menu').getByRole('button', { name: 'Wait', exact: true }).click();
  await expect(page.locator('#endturn')).toBeEnabled();
  await expect(page.locator('#nextunit')).toHaveText('Next (1)');
  const moved = await savedGame(page);
  expect(moved.state.units.find(u => u.owner === 0 && u.x === 2)?.hasMoved).toBe(true);

  await page.reload();
  await expect(page.locator('#endturn')).toBeEnabled();
  expect((await savedGame(page)).state).toEqual(moved.state);
  const resumed = await savedGame(page);
  await expect(page.locator('#nextunit')).toHaveText('Next (1)');
  await tapTile(page, 3, 3);
  await tapTile(page, 4, 3);
  await page.locator('#menu').getByRole('button', { name: 'Fire', exact: true }).click();
  const targetPoint = await tapTile(page, 5, 3);
  const preview = page.getByRole('region', { name: 'Combat preview' });
  await expect(preview).toBeVisible();
  const bounds = await preview.boundingBox();
  const footer = await page.locator('footer').boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(footer!.y + 1);
  const fireBounds = await preview.getByRole('button', { name: 'Fire', exact: true }).boundingBox();
  expect(Math.hypot(fireBounds!.x + fireBounds!.width / 2 - targetPoint.x,
    fireBounds!.y + fireBounds!.height / 2 - targetPoint.y)).toBeLessThan(90);
  expect(bounds!.y > targetPoint.y || bounds!.y + bounds!.height < targetPoint.y).toBe(true);

  expect(await savedGame(page)).toEqual(resumed);
  await page.screenshot({ path: test.info().outputPath('attack-preview.png') });
  const originalViewport = page.viewportSize()!;
  for (const viewport of [{ width: 320, height: 480 }, { width: 800, height: 420 }]) {
    await page.setViewportSize(viewport);
    await expect(async () => {
      const rect = (await preview.boundingBox())!;
      const top = (await page.locator('header').boundingBox())!;
      const bottom = (await page.locator('footer').boundingBox())!;
      expect(rect.x).toBeGreaterThanOrEqual(8);
      expect(rect.x + rect.width).toBeLessThanOrEqual(viewport.width - 8);
      expect(rect.y).toBeGreaterThanOrEqual(top.y + top.height + 7);
      expect(rect.y + rect.height).toBeLessThanOrEqual(bottom.y - 7);
    }).toPass();
  }
  await page.setViewportSize(originalViewport);

  await preview.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(preview).not.toBeVisible();
  await expect(page.locator('#nextunit')).toHaveText('Next (1)');
  expect(await savedGame(page)).toEqual(resumed);
  await tapTile(page, 5, 3);
  await preview.getByRole('button', { name: 'Fire', exact: true }).click();
  await expect(preview).not.toBeVisible();
  await expect(page.locator('#endturn')).toBeEnabled();
  await expect(page.locator('#nextunit')).toBeDisabled();
  const fired = await savedGame(page);
  expect(fired.history?.events.map(event => event.action)).toMatchObject([
    { actionId: 'ACTION_WAIT', to: { x: 2, y: 3 } },
    { actionId: 'ACTION_FIRE', to: { x: 4, y: 3 }, target: { x: 5, y: 3 } },
  ]);
  expect(fired.state.units.find(u => u.owner === 0 && u.x === 4)?.hasMoved).toBe(true);
  expect(fired.state.units.find(u => u.owner === 1)!.hp).toBeLessThan(10);

  await page.reload();
  await expect(page.locator('#endturn')).toBeEnabled();
  expect((await savedGame(page)).state).toEqual(fired.state);
  await expect(page.locator('#nextunit')).toBeDisabled();
  await page.locator('#endturn').click();
  await expect(page.locator('#turn')).toContainText('P2');
  const ended = await savedGame(page);
  await page.reload();
  await expect(page.locator('#turn')).toContainText('P2');
  expect((await savedGame(page)).state).toEqual(ended.state);
  await expect(page.locator('#recipient')).toHaveText('Pass to Player 2');
  await page.keyboard.press('Escape');
  await expect(page.locator('#pass')).toBeVisible();
  await page.locator('#ready').click();
  await expect(page.locator('#strikes')).toContainText('Infantry from Plains');
  await page.locator('#strikes button').click();
  await expect(page.locator('#report')).toBeHidden();
  await page.locator('#hits').click();
  await page.locator('#reviewDone').click();
  await page.locator('#endturn').click();
  await page.locator('#ready').click();
  await expect(page.locator('#hits')).toBeHidden();
  expect((await savedGame(page)).reports).toEqual([[], []]);
  expect(errors).toEqual([]);
});

test('preserves a damaged save until a new match is started', async ({ page }) => {
  await page.addInitScript(key => localStorage.setItem(key, '{damaged'), SAVE_KEY);
  await openGame(page);
  await expect(page.locator('#saveIndicator')).toHaveText('Unsaved');
  expect(await page.evaluate(key => localStorage.getItem(key), SAVE_KEY)).toBe('{damaged');
  await startGame(page);
  expect((await savedGame(page)).version).toBe(1);
});

test('storage failures leave the match playable and report it', async ({ page }) => {
  await page.addInitScript(key => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new DOMException('Storage is full', 'QuotaExceededError');
      setItem.call(this, name, value);
    };
  }, SAVE_KEY);
  await openGame(page);
  await expect(page.locator('#saveIndicator')).toHaveText('Unsaved');
  await page.locator('#endturn').click();
  await expect(page.locator('#turn')).toContainText('P2');
  await page.locator('#settings').click();
  await expect(page.locator('#saveStatus')).toContainText(/save|storage/i);
});

test('one-time fog URL option does not restart a resumed match', async ({ page }) => {
  await page.goto(`?map=${mapId}&fog=1`);
  await expect(page.locator('#endturn')).toBeEnabled();
  await expect(page).not.toHaveURL(/fog=/);
  await page.locator('#endturn').click();
  await expect(page.locator('#turn')).toContainText('P2');
  const before = await savedGame(page);
  expect(before.config.fog).toBe('war');
  await page.reload();
  await expect(page.locator('#turn')).toContainText('P2');
  expect((await savedGame(page)).state).toEqual(before.state);
});


test('coordinated opponent is separate from Commander Wars and survives save/resume', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await openGame(page);
  await page.locator('#newgame').click();
  const seats = page.locator('#seatRows tr');
  const opponent = seats.nth(1).locator('select').last();
  await seats.nth(1).locator('select').nth(2).selectOption('ai');
  await expect(opponent.locator('option[value="commanderwars"]')).toHaveText('Commander Wars');
  await expect(opponent.locator('option[value="coordinated"]')).toHaveText('Coordinated (experimental)');
  await opponent.selectOption('commanderwars');
  await expect(opponent).toHaveValue('commanderwars');
  await opponent.selectOption('coordinated');
  await page.locator('#setupStart').click();
  await expect(page.locator('#saveIndicator')).toHaveText('Saved');
  expect((await savedGame(page)).config.seats[1].agent).toBe('coordinated');

  await page.locator('#endturn').click();
  await expect.poll(async () => (await savedGame(page)).state.day).toBe(2);
  await expect(page.locator('#endturn')).toBeEnabled();
  const before = await savedGame(page);
  expect(before.agentStates?.['1']).toMatchObject({ key: 'coordinated', state: expect.any(Object) });
  expect(before.state.units.some(unit => unit.owner === 1 && (unit.x !== 5 || unit.y !== 3))).toBe(true);

  await page.reload();
  await expect(page.locator('#endturn')).toBeEnabled();
  const resumed = await savedGame(page);
  expect(resumed.config.seats[1].agent).toBe('coordinated');
  expect(resumed.agentStates).toEqual(before.agentStates);
  expect(resumed.state).toEqual(before.state);

  // A fresh autosave must contain the restored agent, not just the old disk payload.
  await expect(page.locator('#nextunit')).toHaveText('Next (2)');
  await tapTile(page, 1, 3);
  await expect(page.locator('.tactical-name')).toHaveText('Infantry');
  await tapTile(page, 2, 3);
  await page.locator('#menu').getByRole('button', { name: 'Wait', exact: true }).click();
  await expect(page.locator('#endturn')).toBeEnabled();
  expect((await savedGame(page)).agentStates).toEqual(before.agentStates);
  expect(errors).toEqual([]);
});

test('undo takes back a move, but not an attack, and actions make sound', async ({ page }) => {
  const sounds: string[] = [];
  page.on('request', request => {
    const match = /\/sounds\/([^/?]+\.wav)/.exec(request.url());
    if (match) sounds.push(match[1]);
  });
  await openGame(page);
  await startGame(page);
  const undo = page.locator('#undo');
  await expect(undo).toBeHidden();

  // A plain move can be taken back: the unit returns and is ready again.
  await tapTile(page, 1, 3);
  await tapTile(page, 2, 3);
  await page.locator('#menu').getByRole('button', { name: 'Wait', exact: true }).click();
  await expect(page.locator('#nextunit')).toHaveText('Next (1)');
  await expect(undo).toBeVisible();
  await undo.click();
  await expect(page.locator('#nextunit')).toHaveText('Next (2)');
  await expect(undo).toBeHidden();
  const restored = await savedGame(page);
  expect(restored.history?.events).toEqual([]);
  expect(restored.state.units.find(u => u.owner === 0 && u.x === 1 && u.y === 3)?.hasMoved).toBe(false);
  expect(restored.state.units.some(u => u.owner === 0 && u.x === 2)).toBe(false);

  // The walk asked for its sound, and the menu for its click.
  await expect.poll(() => sounds.some(name => name.startsWith('move'))).toBe(true);
  expect(sounds).toContain('okay.wav');

  // An attack rolls dice, so there is nothing to take back afterwards.
  await tapTile(page, 3, 3);
  await tapTile(page, 4, 3);
  await page.locator('#menu').getByRole('button', { name: 'Fire', exact: true }).click();
  await tapTile(page, 5, 3);
  await page.getByRole('button', { name: 'Fire', exact: true }).last().click();
  await expect(page.locator('#nextunit')).toHaveText('Next (1)');
  await expect(undo).toBeHidden();
});

test('confirming a cannon shot spends its charge once, cancellation and reload preserve it', async ({ page }) => {
  await battlefield(page, scene => {
    scene.buildings = [{ x: 1, y: 3, owner: 0, id: 'ZMINICANNON_E', fireCount: 1, sprites: [] }];
    scene.units = [
      { x: 0, y: 0, owner: 0, id: 'INFANTRY', hp: 10, sprites: [] },
      { x: 2, y: 3, owner: 1, id: 'INFANTRY', hp: 10, sprites: [] },
      { x: 3, y: 3, owner: 1, id: 'HEAVY_TANK', hp: 10, sprites: [] },
    ];
  });
  await openGame(page);
  const initial = await savedGame(page);
  const menu = page.locator('#menu');
  const start = async () => {
    await tapTile(page, 1, 3);
    await menu.getByRole('button', { name: /Fire cannon/ }).click();
    await expect(page.locator('#status')).toContainText('Choose');
  };
  await start();
  await tapTile(page, 0, 0);
  await expect(menu).toBeHidden();
  await start();
  await tapTile(page, 3, 3);
  await menu.getByRole('button', { name: 'Cancel' }).click();
  expect(await savedGame(page)).toEqual(initial);
  await start();
  await tapTile(page, 3, 3);
  await menu.getByRole('button', { name: /Confirm fire cannon/ }).click();
  const fired = await savedGame(page);
  expect(fired.state.buildings[0].fireCount).toBe(0);
  expect(fired.state.units.find(u => u.unitID === 'HEAVY_TANK')!.hp).toBe(7);
  expect(fired.history!.events).toMatchObject([{ action: {
    kind: 'building', actionId: 'ACTION_CANNON_FIRE', at: { x: 1, y: 3 }, steps: [{ x: 3, y: 3 }],
  } }]);
  expect(fired.reports?.[1]).toHaveLength(1);
  await page.reload();
  await expect(page.locator('#nextunit')).toHaveText('Next (1)');
  await tapTile(page, 1, 3);
  await expect(menu.getByRole('button', { name: /Recharging/ })).toBeDisabled();
  await menu.getByText('Cancel').click();
  await page.locator('#libraryOpen').click();
  await page.locator('#replayOpen').click();
  await page.locator('#nextOrder').click();
  await expect(page.locator('#replayOrder')).toContainText('Cannon Fire');
  expect(await savedGame(page)).toEqual(fired);

  // Fixed-damage weapons remain committed with a computer opponent too.
  // In that case there is no human inbox entry to lock out undo.
  await page.goto('?new=1&ai=2');
  await expect(page.locator('#endturn')).toBeEnabled();
  await start();
  await tapTile(page, 3, 3);
  await menu.getByRole('button', { name: /Confirm fire cannon/ }).click();
  await expect(page.locator('#endturn')).toBeEnabled();
  expect((await savedGame(page)).state.buildings[0].fireCount).toBe(0);
  await expect(page.locator('#undo')).toBeHidden();
});

test('results include casualties and jump to a decisive strike in a completed replay', async ({ page }) => {
  await battlefield(page, scene => {
    scene.units = [
      { x: 3, y: 3, owner: 0, id: 'HEAVY_TANK', hp: 10, sprites: [] },
      { x: 4, y: 3, owner: 1, id: 'INFANTRY', hp: 1, sprites: [] },
    ];
  });
  await openGame(page);
  await tapTile(page, 3, 3);
  await tapTile(page, 3, 3);
  await page.locator('#menu').getByRole('button', { name: 'Fire', exact: true }).click();
  await tapTile(page, 4, 3);
  await page.locator('.tactical-button--fire').click();
  await expect(page.locator('#banner-title')).toContainText('Player 1 wins');
  const won = await savedGame(page);
  await page.locator('#statsOpen').click();
  await expect(page.locator('#resultsBody tr')).toHaveCount(2);
  await expect(page.locator('#resultsBody tr').last().locator('td').nth(1)).toHaveText('1');
  await expect(page.locator('#highlights button')).toContainText('Infantry destroyed');
  await page.screenshot({ path: test.info().outputPath('results.png') });
  await page.locator('#highlights button').click();
  await expect(page.locator('#replayCount')).toHaveText('1 / 1');
  await expect(page.locator('#replayView')).toHaveValue('all');
  await expect(page.locator('#replayOrder')).toContainText('Infantry destroyed');
  await page.locator('#prevOrder').click();
  await page.selectOption('#replayView', '1');
  await expect(page.locator('#replayOrder')).toHaveText('Opening position');
  await page.locator('#nextOrder').click();
  await expect(page.locator('#replayCount')).toHaveText('1 / 1');
  await page.locator('#replayClose').click();
  await page.locator('#summaryClose').click();
  await page.locator('#banner-close').click();
  await page.locator('#libraryOpen').click();
  await page.locator('#results').click();
  await expect(page.locator('#summaryTitle')).toContainText('Player 1 wins');
  await page.locator('#summaryClose').click();

  // A shared replay offers results and can seek directly from a highlight
  // even without creating a playable slot or another replay instance.
  await page.setInputFiles('#importFile', {
    name: 'victory.replay.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'iron-accord-replay', version: 1, battle: won })),
  });
  await expect(page.locator('#replayCount')).toHaveText('0 / 1');
  await page.locator('#replayResults').click();
  await expect(page.locator('#summaryTitle')).toContainText('Player 1 wins');
  await page.locator('#highlights button').click();
  await expect(page.locator('#replayCount')).toHaveText('1 / 1');
  await expect(page.locator('#summary')).toBeHidden();
  await expect(page.locator('#replayOrder')).toContainText('Infantry destroyed');
  expect(await savedGame(page)).toEqual(won);
});

test('an instant computer attack appears once in the next human inbox and after reload', async ({ page }) => {
  await battlefield(page, scene => {
    scene.units = [
      { x: 0, y: 0, owner: 0, id: 'INFANTRY', hp: 10, sprites: [] },
      { x: 3, y: 3, owner: 0, id: 'INFANTRY', hp: 10, sprites: [] },
      { x: 4, y: 3, owner: 1, id: 'HEAVY_TANK', hp: 10, sprites: [] },
    ];
  });
  await openGame(page);
  await page.locator('#settings').click();
  await page.selectOption('#optSpeed', 'Instant');
  await page.locator('#settingsClose').click();
  await page.locator('#newgame').click();
  await page.locator('#vsComputer').click();
  await page.locator('#setupStart').click();
  await page.locator('#endturn').click();
  await expect(page.locator('#turn')).toContainText('Day 2');
  await expect(page.locator('#hits')).toHaveText('1 hit');
  const attacked = await savedGame(page);
  expect(attacked.history?.events.filter(e => e.hits)).toHaveLength(1);
  expect(attacked.reports?.[0]).toHaveLength(1);
  await page.reload();
  await page.locator('#hits').click();
  await expect(page.locator('#strikes button')).toHaveCount(1);
  await expect(page.locator('#strikes button')).toContainText(/Infantry · 4, 4/);
  await page.locator('#strikes button').click();
  await expect(page.locator('#report')).toBeHidden();
  expect((await savedGame(page)).reports).toEqual(attacked.reports);
});

test('D-Island meteor destruction refreshes the map, artwork, minimap and saved terrain', async ({ page }) => {
  const tile = (x: number, y: number) => tapTile(page, x, y, 16, 13);
  await page.setViewportSize({ width: 610, height: 800 });
  await page.route('**/scenes/2-player-d-island.json', async route => {
    const response = await route.fetch();
    const scene = await response.json() as Scene;
    // Keep the entire generated map and place two tanks in range of its meteor.
    scene.units = [
      { x: 4, y: 4, id: 'HEAVY_TANK', hp: 10, owner: 0, sprites: [] },
      { x: 6, y: 4, id: 'HEAVY_TANK', hp: 10, owner: 0, sprites: [] },
      { x: 13, y: 8, id: 'INFANTRY', hp: 10, owner: 1, sprites: [] },
    ];
    await route.fulfill({ response, json: scene });
  });
  const overview = () => page.locator('#minimap').evaluate(element => {
    const canvas = element as HTMLCanvasElement;
    const pos = canvas.width / 16 * 5.5;
    return [...canvas.getContext('2d')!.getImageData(pos, pos, 1, 1).data].slice(0, 3);
  });
  const art = () => page.locator('#stage').evaluate(element => {
    const c = element as HTMLCanvasElement;
    const dpr = c.width / c.clientWidth;
    const band = document.querySelector('header')!.getBoundingClientRect().bottom
      + document.querySelector('footer')!.getBoundingClientRect().top;
    const x = c.clientWidth / 2 - 100, y = band / 2 - 40;
    const pixels = c.getContext('2d')!.getImageData(x * dpr - 7, y * dpr - 7, 14, 14).data;
    return [...pixels].filter((_, i) => i % 4 === 1).reduce((a, b) => a + b, 0) / 196;
  });
  await page.goto('?map=2-player-d-island');
  await expect(page.locator('#nextunit')).toHaveText('Next (2)');
  await expect(page.locator('#minimap')).toBeVisible();
  expect(await overview()).toEqual([138, 92, 194]);
  const before = await savedGame(page);
  expect(before.state.terrain.filter(t => t.terrainID === 'PLASMA')).toHaveLength(7);
  for (const x of [4, 6]) {
    await tile(x, 4);
    await tile(x, 4);
    await page.locator('#menu').getByRole('button', { name: 'Fire', exact: true }).click();
    await tile(5, 4);
    await page.locator('.tactical-button--fire').click();
    await expect(page.locator('#endturn')).toBeEnabled();
  }
  const after = await savedGame(page);
  expect(after.state.terrain.filter(t => t.terrainID === 'PLASMA')).toHaveLength(0);
  expect(after.state.terrain.find(t => t.x === 5 && t.y === 4)!.terrainID).toBe('PLAINS_PLASMA');
  expect(after.scene.terrainIds[after.scene.terrain[4][5]]).toBe('METEOR');
  await expect.poll(overview).toEqual([143, 202, 85]);
  await expect.poll(art).toBeGreaterThan(125);
  await tile(5, 5);
  await expect(page.locator('#status')).toContainText(/plains/i);
  await page.reload();
  await expect(page.locator('#title')).toContainText('D-Island');
  await expect.poll(overview).toEqual([143, 202, 85]);
  await expect.poll(art).toBeGreaterThan(125);
  expect((await savedGame(page)).state).toEqual(after.state);
});

test('unload previews keep shroud intact and a confirmed drop replays on the recorded tile', async ({ page }) => {
  await battlefield(page, scene => {
    const initial = { fuel: -1, ammo1: -1, ammo2: -1, rank: 0, capturePoints: 0, hasMoved: false, hidden: false };
    scene.units = [
      { x: 1, y: 3, owner: 0, id: 'APC', hp: 10, sprites: [], start: { ...initial,
        transported: [{ ...initial, unitID: 'INFANTRY', playerID: 0, hp: 10, transported: [] }] } },
      { x: 7, y: 3, owner: 1, id: 'HEAVY_TANK', hp: 10, sprites: [] },
    ];
  });
  await openGame(page);
  await page.locator('#newgame').click();
  await page.selectOption('#cfgFog', 'shroud');
  await page.locator('#setupStart').click();
  await expect(page.locator('#nextunit')).toHaveText('Next (1)');
  const before = await savedGame(page);
  const preview = async () => {
    await tapTile(page, 1, 3);
    await tapTile(page, 6, 3);
    await page.locator('#menu').getByRole('button', { name: 'Unload' }).click();
    await expect(page.locator('#status')).toContainText('drop tile');
  };
  await preview();
  await tapTile(page, 0, 0);
  expect(await savedGame(page)).toEqual(before);
  await tapTile(page, 7, 3);
  await expect(page.locator('#status')).toHaveText('Unexplored');
  await preview();
  await tapTile(page, 6, 2);
  await expect(page.locator('#endturn')).toBeEnabled();
  const after = await savedGame(page);
  expect(after.history?.events).toMatchObject([{ action: {
    actionId: 'ACTION_UNLOAD', to: { x: 6, y: 3 }, steps: [{ x: 6, y: 2 }],
  } }]);
  expect(after.state.units.find(u => u.unitID === 'INFANTRY')).toMatchObject({ x: 6, y: 2 });
  await expect(page.locator('#undo')).toBeHidden();
  await page.locator('#libraryOpen').click();
  await page.locator('#replayOpen').click();
  await page.locator('#nextOrder').click();
  await expect(page.locator('#replayOrder')).toContainText('APC · Unload');
});

test('a loaded landing craft can cancel a partial drop, then unload both passengers as one order', async ({ page }) => {
  await battlefield(page, scene => {
    const initial = { fuel: -1, ammo1: -1, ammo2: -1, rank: 0, capturePoints: 0, hasMoved: false, hidden: false };
    scene.terrainIds = ['BEACH'];
    scene.units = [
      { x: 1, y: 3, owner: 0, id: 'LANDER', hp: 10, sprites: [], start: { ...initial,
        transported: ['INFANTRY', 'LIGHT_TANK'].map(unitID => ({ ...initial, unitID, playerID: 0, hp: 10, transported: [] })) } },
      { x: 7, y: 3, owner: 1, id: 'INFANTRY', hp: 10, sprites: [] },
    ];
  });
  await openGame(page);
  const before = await savedGame(page);
  const menu = page.locator('#menu');
  const dropTank = async () => {
    await tapTile(page, 1, 3);
    await tapTile(page, 2, 3);
    await menu.getByRole('button', { name: 'Unload' }).click();
    await menu.getByRole('button', { name: /tank/i }).click();
    await tapTile(page, 2, 2);
    await expect(menu.getByText('Finish unloading')).toBeVisible();
  };
  await dropTank();
  await menu.getByText('Cancel').click();
  expect(await savedGame(page)).toEqual(before);
  await dropTank();
  await menu.getByRole('button', { name: /infantry/i }).click();
  await tapTile(page, 2, 4);
  const after = await savedGame(page);
  expect(after.history?.events).toMatchObject([{ action: {
    actionId: 'ACTION_UNLOAD', to: { x: 2, y: 3 }, steps: ['1', { x: 2, y: 2 }, '0', { x: 2, y: 4 }],
  } }]);
  expect(after.state.units.find(u => u.unitID === 'LANDER')).toMatchObject({ x: 2, y: 3, loaded: [] });
  expect(after.state.units.find(u => u.unitID === 'LIGHT_TANK')).toMatchObject({ x: 2, y: 2 });
  expect(after.state.units.find(u => u.unitID === 'INFANTRY' && !u.owner)).toMatchObject({ x: 2, y: 4 });
  await page.reload();
  await expect(page.locator('#endturn')).toBeEnabled();
  await page.locator('#libraryOpen').click();
  await page.locator('#replayOpen').click();
  await page.locator('#nextOrder').click();
  await expect(page.locator('#replayOrder')).toContainText('Unload');
});

test('a special factory shows its door, confirms deployment and replays the chosen unit', async ({ page }) => {
  await battlefield(page, scene => {
    scene.buildings = [{ x: 4, y: 3, owner: 0, id: 'ZBLACKHOLE_FACTORY', fireCount: 7, sprites: [] }];
    scene.units = [
      { x: 0, y: 0, owner: 0, id: 'INFANTRY', hp: 10, sprites: [] },
      { x: 8, y: 6, owner: 1, id: 'INFANTRY', hp: 10, sprites: [] },
    ];
  });
  await openGame(page);
  const menu = page.locator('#menu');
  await tapTile(page, 4, 3);
  await menu.getByRole('button', { name: /Deploy at door 1/ }).click();
  await menu.getByRole('button', { name: /^Infantry/i }).first().click();
  await expect(page.locator('#status')).toContainText('3, 5');
  await menu.getByRole('button', { name: /Confirm deploy at door 1/ }).click();
  await expect(page.locator('#endturn')).toBeEnabled();
  const after = await savedGame(page);
  expect(after.state.units.find(u => u.x === 2 && u.y === 4)).toMatchObject({ owner: 0, unitID: 'INFANTRY' });
  expect(after.history!.events).toMatchObject([{ deployed: 1, action: { kind: 'building',
    actionId: 'ACTION_BLACKHOLEFACTORY_DOOR1', steps: ['INFANTRY'] } }]);
  await page.locator('#libraryOpen').click();
  await page.locator('#replayOpen').click();
  await page.locator('#nextOrder').click();
  await expect(page.locator('#replayOrder')).toContainText('Deployed Infantry');
});
