import { describe, expect, it, vi } from 'vitest';
import { bootstrap } from '../src/game/bootstrap.node.ts';
import { Game } from '../src/game/game.ts';
import type { Unit } from '../src/host/unit.ts';
import { animateFeedback, captureFeedback } from '../src/ui/action-feedback.ts';
import type { LiveUnit, SceneRenderer } from '../src/render/renderer.ts';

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
  it('stages the counter after contact and keeps a hidden shooter off the board', () => {
    const { game, map, mover, enemy } = setup();
    const defender = map.addUnit('INFANTRY', enemy, 2, 0);
    const to = { x: 1, y: 0 }, target = { x: 2, y: 0 };
    const fire = { kind: 'unit' as const, uid: mover.uid, actionId: 'ACTION_FIRE', to, target };
    map.vision.update();
    const before = [visible(mover), visible(defender)];
    const finish = captureFeedback(game, before, mover, to, fire);
    const hidden = captureFeedback(game, [before[1]], mover, to, fire);
    expect(game.attack(mover, to, target)).toBe(true);
    const observed = finish();
    expect(observed.shot).toMatchObject({ from: to, target, counter: true });
    expect(hidden().shot).toBeUndefined();
    expect(hidden().effects).toHaveLength(1);
    const renderer = {
      animateMove: vi.fn(() => 110), shoot: vi.fn((_from, _to, delay: number) => delay + 190),
      holdUnit: vi.fn(), burst: vi.fn(), addEffect: vi.fn(), raiseFlag: vi.fn(),
    };
    const luck = rng.getState();
    animateFeedback(game, renderer as unknown as SceneRenderer, null, observed);
    expect(renderer.shoot.mock.calls.map(args => args.slice(0, 3))).toEqual([[to, target, 110], [target, to, 300]]);
    expect(renderer.burst.mock.calls.map(args => args[1])).toEqual([300, 490]);
    expect(renderer.holdUnit.mock.calls.map(args => args[1])).toEqual([300, 490]);
    expect(rng.getState()).toBe(luck);
  });

  it('does not draw a projectile back to a shooter that is no longer visible', () => {
    const { game, player, map, mover, enemy } = setup();
    const other = map.addUnit('INFANTRY', enemy, 1, 0);
    const from = { x: 1, y: 0 }, target = { x: 0, y: 0 };
    vi.spyOn(player, 'getFieldVisible').mockImplementation(x => x === target.x);
    const renderer = { shoot: vi.fn(), burst: vi.fn(), holdUnit: vi.fn(), addEffect: vi.fn() };
    animateFeedback(game, renderer as unknown as SceneRenderer, player, {
      shot: { from, target, actor: visible(other), defender: visible(mover), counter: true },
      effects: [from, target].map(tile => ({ ...tile, text: '−2 HP', color: '#ff8a80' })),
    });
    expect(renderer.shoot).not.toHaveBeenCalled();
    expect(renderer.holdUnit).not.toHaveBeenCalled();
    expect(renderer.burst).toHaveBeenCalledOnce();
    expect(renderer.addEffect).toHaveBeenCalledOnce();
    expect(renderer.addEffect.mock.calls[0].slice(0, 3)).toEqual([0, 0, '−2 HP']);
  });

  it('omits the entire shot when an unseen blocker interrupts a planned attack', () => {
    const { game, map, mover, enemy } = setup();
    const blocker = map.addUnit('INFANTRY', enemy, 2, 0);
    const defender = map.addUnit('INFANTRY', enemy, 4, 0);
    blocker.setHidden(true);
    map.vision.update();
    const to = { x: 3, y: 0 }, target = { x: 4, y: 0 };
    const finish = captureFeedback(game, [visible(mover), visible(defender)], mover, to,
      { kind: 'unit', uid: mover.uid, actionId: 'ACTION_FIRE', to, target });
    expect(game.attack(mover, to, target)).toBe(true);
    expect(finish().shot).toBeUndefined();
    expect(finish().effects[0]?.text).toBe('TRAP!');
    expect(defender.getHp()).toBe(10);
  });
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
