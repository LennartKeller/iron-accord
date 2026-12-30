import { describe, expect, it } from 'vitest';
import { bootstrap } from '../src/game/bootstrap.node.ts';
import { Game } from '../src/game/game.ts';
import { applyAction, type ActionDescriptor } from '../src/ai/actions.ts';
import { GameEnvironment } from '../src/ai/environment.ts';
import { HeuristicAgent } from '../src/ai/heuristic.ts';
import { snapshot } from '../src/game/snapshot.ts';
import { gameMapFromScene } from '../src/game/fromscene.ts';
import { sceneConfig } from '../src/game/config.ts';
import { createSave, isSavedGame, requireSaveScripts, restoreSave } from '../src/game/save.ts';
import { recordOrder, startHistory, battleSummary, ReplayCursor } from '../src/game/history.ts';
import type { Scene } from '../src/maps/scene.ts';

const first = bootstrap(), viewer = bootstrap();
const scene: Scene = {
  id: 'history', name: 'Test', category: '', author: '', description: '',
  width: 9, height: 6, terrainIds: ['PLAINS'], spriteIds: [], tables: [],
  terrain: Array.from({ length: 6 }, () => Array(9).fill(0)), tileSprites: Array.from({ length: 54 }, () => []),
  players: ['OS', 'BM'].map((army, team) => ({ army, team, funds: 12000, color: '#ffffff', colorTable: '' })),
  buildings: [
    { id: 'FACTORY', owner: 0, x: 0, y: 1, sprites: [] },
    { id: 'FACTORY', owner: 1, x: 8, y: 1, sprites: [] },
    { id: 'TOWN', owner: -1, x: 3, y: 3, sprites: [] },
    { id: 'ZMINICANNON_E', owner: 0, x: 1, y: 4, fireCount: 1, sprites: [] },
  ],
  units: [
    { id: 'INFANTRY', owner: 0, x: 2, y: 3, hp: 10, sprites: [] },
    { id: 'LIGHT_TANK', owner: 0, x: 3, y: 1, hp: 10, sprites: [] },
    { id: 'INFANTRY', owner: 1, x: 5, y: 1, hp: 4, sprites: [] },
    { id: 'INFANTRY', owner: 1, x: 2, y: 4, hp: 10, sprites: [] },
    { id: 'ARTILLERY', owner: 1, x: 7, y: 4, hp: 10, sprites: [] },
  ],
};
const config = sceneConfig(scene);
const fresh = (host = first) => new Game(gameMapFromScene(scene, host.registry, config), host.registry, host.animations);
function match() {
  const game = fresh();
  const history = startHistory(game);
  const frames = [snapshot(game)];
  function commit(action: ActionDescriptor) {
    const finish = recordOrder(game, first.rng, action, history);
    expect(applyAction(game, action), JSON.stringify(action)).toBe(true);
    finish();
    game.clearSelection();
    game.checkGameOver();
    frames.push(snapshot(game));
  }
  return { game, history, frames, commit };
}

describe('battle history', () => {
  it('replays a purchase, fire, building shot, capture and turn boundaries exactly after export', () => {
    const { game, history, commit, frames } = match();
    commit({ kind: 'build', at: { x: 0, y: 1 }, unitId: 'INFANTRY' });
    commit({ kind: 'unit', uid: 2, actionId: 'ACTION_FIRE', to: { x: 4, y: 1 }, target: { x: 5, y: 1 } });
    commit({ kind: 'building', at: { x: 1, y: 4 }, actionId: 'ACTION_CANNON_FIRE', steps: [{ x: 2, y: 4 }] });
    commit({ kind: 'unit', uid: 1, actionId: 'ACTION_CAPTURE', to: { x: 3, y: 3 } });
    commit({ kind: 'endTurn' });
    commit({ kind: 'endTurn' });
    commit({ kind: 'unit', uid: 1, actionId: 'ACTION_CAPTURE', to: { x: 3, y: 3 } });
    const live = snapshot(game), luck = first.rng.getState();
    const save = JSON.parse(JSON.stringify({ ...createSave(game, scene, config, first.rng), history }));
    expect(isSavedGame(save)).toBe(true);
    requireSaveScripts(viewer.registry, save);
    const cursor = new ReplayCursor(fresh(viewer), viewer.rng, save.history);
    expect(cursor.turn(1)).toBe(5);
    for (const index of [1, 2, 7, 5, 6, 3, 0, 4, 7]) {
      expect(cursor.seek(index)).toBe(true);
      expect(snapshot(cursor.game)).toEqual(frames[index]);
    }
    expect(cursor.turn(-1)).toBe(6);
    expect(snapshot(game)).toEqual(live);
    expect(first.rng.getState()).toBe(luck);
    const report = battleSummary(history, live);
    expect(report.totals[0]).toMatchObject({ deployed: 1, spent: 1000, captured: 1, lost: 0, start: 2, held: 3 });
    expect(report.totals[1].lost).toBe(1);
    expect(report.highlights.map(h => h.index)).toContain(2);
    expect(report.highlights.map(h => h.index)).toContain(7);
  });

  it('restores a long seeded AI battle through seek checkpoints and a mid-game save', async () => {
    const { game, history, commit, frames } = match();
    first.rng.reseed(730);
    const env = new GameEnvironment(game.map, first.registry, { rng: first.rng }, game);
    const agent = new HeuristicAgent();
    for (let i = 0; i < 128 && !game.over; i++) {
      if (!i || history.events.at(-1)?.action.kind === 'endTurn') agent.beginTurn(env);
      const action = await agent.selectAction(env, env.legalActions());
      commit(action ?? { kind: 'endTurn' });
      if (i === 18) restoreSave(game, first.rng, createSave(game, scene, config, first.rng));
    }
    expect(history.events.length).toBeGreaterThan(32);
    const cursor = new ReplayCursor(fresh(viewer), viewer.rng, history);
    expect(cursor.seek(32, 3)).toBe(false);
    expect(cursor.index).toBe(3);
    for (const i of [cursor.length, 32, 23, 0, 31, cursor.length]) {
      cursor.seek(i);
      expect(snapshot(cursor.game)).toEqual(frames[i]);
    }
  });

  it('keeps cargo out of casualty counts until its carrier is destroyed', () => {
    const { game, history, commit } = match();
    const player = game.map.players[0];
    const carrier = game.map.addUnit('APC', player, 1, 3);
    commit({ kind: 'unit', uid: 1, actionId: 'ACTION_LOAD', to: { x: 1, y: 3 } });
    expect(history.events[0].hits).toBeUndefined();
    const finish = recordOrder(game, first.rng, { kind: 'endTurn' }, history);
    carrier.setHp(0);
    game.cleanupDead();
    finish();
    expect(battleSummary(history, snapshot(game)).totals[0].lost).toBe(2);
  });

  it('refuses malformed timelines and does not advance through a rejected order', () => {
    const { game, history, commit } = match();
    commit({ kind: 'endTurn' });
    const save = { ...createSave(game, scene, config, first.rng), history };
    const cursor = new ReplayCursor(fresh(viewer), viewer.rng, history);
    history.events[0].seat = 1;
    expect(() => cursor.seek(1)).toThrow('order 1');
    expect(cursor.index).toBe(0);
    history.events[0].action = { kind: 'unit', uid: 1, actionId: 'ACTION_FIRE', to: { x: 9, y: 9 } };
    expect(isSavedGame(save)).toBe(false);
    history.events.length = 0;
    history.initial.terrain[0].baseTerrain = { ...history.initial.terrain[0], x: 1 };
    expect(isSavedGame(save)).toBe(false);
  });
});
