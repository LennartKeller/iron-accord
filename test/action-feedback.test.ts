import { describe, expect, it } from 'vitest';
import { bootstrap } from '../src/game/bootstrap.node.ts';
import { Game } from '../src/game/game.ts';
import type { Unit } from '../src/host/unit.ts';
import { captureFeedback } from '../src/ui/action-feedback.ts';
import type { LiveUnit } from '../src/render/renderer.ts';

const { createMap, registry, animations, rng } = bootstrap();

function visible(unit: Unit): LiveUnit {
  return { uid: unit.uid, x: unit.x, y: unit.y, owner: unit.getOwner().getPlayerID(), id: unit.getUnitID(), hasMoved: unit.hasMoved, sprites: [] };
}

function setup() {
  const map = createMap(6, 1, 'PLAINS');
  const player = map.addPlayer('os');
  const enemy = map.addPlayer('bm');
  player.team = 0;
  enemy.team = 1;
  const game = new Game(map, registry, animations);
  const mover = map.addUnit('INFANTRY', player, 0, 0);
  return { map, player, enemy, game, mover };
}

describe('action feedback from resolved game actions', () => {
  it('reconstructs the travelled route while retaining the original sprite position', () => {
    const { game, mover } = setup();
    const sprite = visible(mover);
    const finish = captureFeedback(game, [sprite], mover, { x: 3, y: 0 });
    expect(game.performAction('ACTION_WAIT', mover, { x: 3, y: 0 })).toBe(true);
    expect(finish()).toEqual({
      movement: { uid: mover.uid, unit: sprite, path: [0, 1, 2, 3].map(x => ({ x, y: 0 })) },
      effects: [],
    });
    expect(sprite.x).toBe(0);
    expect(mover.x).toBe(3);
  });

  it('truncates an ambushed route before the hidden blocker and places TRAP at the stop', () => {
    const { game, mover, map, enemy } = setup();
    const blocker = map.addUnit('INFANTRY', enemy, 2, 0);
    blocker.setHidden(true);
    map.vision.update();
    const finish = captureFeedback(game, [visible(mover)], mover, { x: 3, y: 0 });
    expect(game.performAction('ACTION_WAIT', mover, { x: 3, y: 0 })).toBe(true);
    const feedback = finish();
    expect(feedback.movement?.path).toEqual([{ x: 0, y: 0 }, { x: 1, y: 0 }]);
    expect(feedback.effects).toEqual([{ x: 1, y: 0, text: 'TRAP!', color: '#ffc857' }]);
  });

  it('reports visible damage without exposing damage to an unseen unit', () => {
    const { game, mover, map, enemy } = setup();
    const unseen = map.addUnit('INFANTRY', enemy, 5, 0);
    const finish = captureFeedback(game, [visible(mover)], null, null);
    mover.setHp(7.5);
    unseen.setHp(3);
    expect(finish().effects).toEqual([{ x: 0, y: 0, text: '−2.5 HP', color: '#ff8a80' }]);
  });

  it('does not animate unseen movers or modify rules while capturing and sampling feedback', () => {
    const { game, mover } = setup();
    const before = { fuel: mover.fuel, hp: mover.getHp(), moved: mover.hasMoved, rng: rng.getState(), x: mover.x, y: mover.y };
    const visibleFinish = captureFeedback(game, [visible(mover)], mover, { x: 3, y: 0 });
    expect(visibleFinish()).toEqual({ movement: undefined, effects: [] });
    const finish = captureFeedback(game, [], mover, { x: 3, y: 0 });
    expect(finish()).toEqual({ movement: undefined, effects: [] });
    expect({ fuel: mover.fuel, hp: mover.getHp(), moved: mover.hasMoved, rng: rng.getState(), x: mover.x, y: mover.y }).toEqual(before);
    expect(game.performAction('ACTION_WAIT', mover, { x: 3, y: 0 })).toBe(true);
    expect(finish()).toEqual({ movement: undefined, effects: [] });
  });
});

describe('loaded APC', () => {
  function convoy() {
    const state = setup();
    const apc = state.map.addUnit('APC', state.player, 1, 0);
    apc.loadUnit(state.mover);
    return { ...state, apc };
  }

  it.each(['neutral', 'enemy'])('cannot capture or build over a %s town', ownership => {
    const { game, apc, map, enemy, mover } = convoy();
    const tile = map.getTerrain(2, 0);
    tile.loadBuilding('TOWN');
    const town = tile.getBuilding()!;
    const owner = ownership === 'neutral' ? null : enemy;
    town.setOwner(owner);
    const to = { x: 2, y: 0 };
    const actions = game.availableActions(apc, to).map(option => option.id);
    for (const id of ['ACTION_CAPTURE', 'ACTION_BUILD_TEMP_AIRPORT']) {
      expect(actions).not.toContain(id);
      expect(game.performAction(id, apc, to)).toBe(false);
    }
    expect(game.performAction('ACTION_WAIT', apc, to)).toBe(true);
    expect(town.getOwner()).toBe(owner);
    expect(apc.getLoadedUnit(0)).toBe(mover);
    expect(apc.getCapturePoints()).toBe(0);
  });

  it('unloading onto a town spends the infantry without taking ownership', () => {
    const { game, apc, map, mover } = convoy();
    const tile = map.getTerrain(2, 0);
    tile.loadBuilding('TOWN');
    expect(game.unloadUnit(apc, 0, 2, 0)).toBe(true);
    expect(mover.hasMoved).toBe(true);
    expect(game.performAction('ACTION_CAPTURE', mover, { x: 2, y: 0 })).toBe(false);
    expect(tile.getBuilding()!.getOwner()).toBeNull();
  });

  it('shows construction separately from capture and restores work on cancelled unload', () => {
    const { game, apc, map, mover } = convoy();
    const to = { x: 2, y: 0 };
    function build() {
      const finish = captureFeedback(game, [visible(apc)], apc, to);
      expect(game.performAction('ACTION_BUILD_TEMP_AIRPORT', apc, to)).toBe(true);
      return finish().effects.map(effect => effect.text);
    }
    expect(build()).toEqual(['BUILD 10/20']);
    expect(map.getTerrain(2, 0).getBuilding()).toBeNull();
    apc.hasMoved = false;
    expect(game.moveForUnload(apc, 3, 0)).toBe(true);
    expect(game.cancelUnloadMove()).toBe(true);
    expect(apc.getCapturePoints()).toBe(10);
    expect(build()).toEqual(['AIRFIELD BUILT']);
    expect(map.getTerrain(2, 0).getBuilding()?.getBuildingID()).toBe('TEMPORARY_AIRPORT');
    expect(apc.getLoadedUnit(0)).toBe(mover);
    expect(apc.getAmmo1()).toBe(0);
  });
});
