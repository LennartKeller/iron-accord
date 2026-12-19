import { expect, test, type Page } from '@playwright/test';
import type { Scene } from '../../src/maps/scene.ts';
import { SAVE_KEY, type SavedGame } from '../../src/game/save.ts';

const mapId = 'pre-deployed-8-bridge-isles';

test.beforeEach(async ({ page }) => {
  // Keep real palettes and sprite assets while making tactics deterministic.
  await page.route(`**/scenes/${mapId}.json`, async route => {
    const response = await route.fetch();
    const original = await response.json() as Scene;
    const plains = original.terrainIds.indexOf('PLAINS');
    const layers = original.tileSprites[original.terrain.flat().indexOf(plains)];
    expect(layers?.length).toBeGreaterThan(0);
    const scene: Scene = {
      ...original, name: 'Browser regression battlefield', width: 9, height: 7,
      players: original.players.slice(0, 2), terrainIds: ['PLAINS'],
      terrain: Array.from({ length: 7 }, () => Array(9).fill(0)),
      tileSprites: Array.from({ length: 63 }, () => layers), buildings: [],
      units: [
        { x: 1, y: 3, id: 'INFANTRY', owner: 0, hp: 10, sprites: [] },
        { x: 3, y: 3, id: 'INFANTRY', owner: 0, hp: 10, sprites: [] },
        { x: 5, y: 3, id: 'INFANTRY', owner: 1, hp: 10, sprites: [] },
      ],
    };
    await route.fulfill({ response, json: scene });
  });
});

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

async function tapTile(page: Page, x: number, y: number) {
  const point = await page.locator('#stage').evaluate((canvas, tile) => {
    const rect = canvas.getBoundingClientRect();
    // The board is fitted to the band between the two bars, not the whole canvas.
    const top = document.querySelector('.bar--top')!.getBoundingClientRect().bottom;
    const bottom = window.innerHeight - document.querySelector('.bar--bottom')!.getBoundingClientRect().top;
    const band = rect.height - top - bottom;
    const scale = Math.max(2.5, Math.min((rect.width - 24) / 144, (band - 24) / 112, 12));
    return { x: rect.left + rect.width / 2 + ((tile.x + 0.5) * 16 - 72) * scale,
      y: rect.top + top + band / 2 + ((tile.y + 0.5) * 16 - 56) * scale };
  }, { x, y });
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
