import { describe, expect, it } from 'vitest';
import { bootstrap } from '../src/game/bootstrap.node.ts';
import { Game } from '../src/game/game.ts';
import { BuildingHost } from '../src/host/building.ts';
import { snapshot } from '../src/game/snapshot.ts';
import { recordOrder, ReplayCursor, startHistory } from '../src/game/history.ts';
import { buildingArea, buildingOrders, deploymentTile } from '../src/ui/building-orders.ts';
import { readyBases } from '../src/ui/turn-focus.ts';
import { resolveBuildingSprites, resolveTile } from '../src/maps/loadmap.ts';
import { asSpriteIndex, buildSpriteIndex } from '../src/cw/sprites.node.ts';

const { registry, createMap, animations, rng } = bootstrap();
const at = { x: 8, y: 8 };
function fixture(type: string) {
  const map = createMap(17, 17, 'PLAINS');
  const player = map.addPlayer('OS');
  const enemy = map.addPlayer('BM');
  enemy.team = 1;
  map.addUnit('INFANTRY', player, 0, 0);
  map.addUnit('INFANTRY', enemy, 16, 16);
  const game = new Game(map, registry, animations);
  const tile = map.getTerrain(at.x, at.y);
  const building = new BuildingHost(map, type, player);
  tile.building = building;
  building.setTerrain(tile);
  building.init();
  building.setFireCount(type === 'ZNEST_FACTORY' ? 1 : 7);
  return { map, game, player, enemy, building };
}

describe('special map artwork', () => {
  it('resolves both gate orientations before and after destruction against the real sprite manifest', () => {
    const sprites = asSpriteIndex(buildSpriteIndex());
    for (const id of ['ZGATE_E_W', 'ZGATE_N_S', 'ZDESTROYED_GATE_E_W', 'ZDESTROYED_GATE_N_S']) {
      const { map, building } = fixture(id);
      map.spriteIndex = sprites;
      resolveBuildingSprites(map, registry);
      expect(building.sprites).toHaveLength(2);
      for (const layer of building.sprites) expect(sprites.has(layer.id), layer.id).toBe(true);
    }
  });

  it('resolves pipeline directions and the shoreline masks used by adjacent biomes', () => {
    const map = createMap(5, 5, 'SEA');
    map.spriteIndex = asSpriteIndex(buildSpriteIndex());
    map.setTerrainID(2, 2, 'BEACH');
    map.setTerrainID(2, 1, 'SNOW');
    map.setTerrainID(1, 2, 'DESERT');
    map.setTerrainID(3, 2, 'WASTE');
    map.setTerrainID(1, 3, 'SNOW_PIPELINE');
    map.setTerrainID(1, 4, 'SNOW_PIPELINE');
    const beach = map.getTerrain(2, 2);
    const pipe = map.getTerrain(1, 3);
    resolveTile(beach, registry, map);
    resolveTile(pipe, registry, map);
    expect(beach.sprites.map(s => s.id)).toEqual(expect.arrayContaining([
      'sea+snow+N+mask', 'sea+desert+W+mask', 'sea+waste+E+mask',
    ]));
    expect(pipe.sprites.map(s => s.id)).toEqual(['snow_Pipeline+S']);
    for (const layer of [...beach.sprites, ...pipe.sprites]) expect(map.spriteExists(layer.id), layer.id).toBe(true);
  });
});

describe('special buildings in the action menu', () => {
  it.each([
    ['ZBLACKHOLE_FACTORY', 'ACTION_BLACKHOLEFACTORY_DOOR1', 6, 9, 6],
    ['ZBLACKHOLE_FACTORY', 'ACTION_BLACKHOLEFACTORY_DOOR2', 7, 9, 5],
    ['ZBLACKHOLE_FACTORYWASTE', 'ACTION_BLACKHOLEFACTORY_DOOR3', 8, 9, 3],
    ['ZNEST_FACTORY', 'ACTION_NEST_FACTORY_DOOR', 8, 8, 0],
  ] as const)('offers %s in an unrestricted game and produces at %s', (type, action, x, y, remaining) => {
    const { game, map, building, player } = fixture(type);
    const before = snapshot(game);
    const item = buildingOrders(game, at).find(b => b.order.actionId === action)!;
    expect(item.disabled).toBe(false);
    expect(readyBases(game)).toContainEqual(at);
    expect(deploymentTile(item.order)).toEqual({ x, y });
    const steps = ['INFANTRY'];
    expect(game.probeBuildingAction(at, action, steps)).toEqual({ kind: 'done' });
    expect(snapshot(game)).toEqual(before);
    expect(game.performBuildingAction(at, action, steps)).toBe(true);
    expect(map.getUnitAt(x, y)?.getOwner()).toBe(player);
    expect(building.getFireCount()).toBe(remaining);
    expect(game.performBuildingAction(at, action, steps)).toBe(false);
  });

  it.each([
    ['ZLASER', 'ACTION_LASER_FIRE', 10, 5],
    ['ZDEATHRAY_S', 'ACTION_DEATHRAY_FIRE', 10, 2],
    ['ZNEST_CENTER_LASER_LEFT', 'ACTION_NEST_LASER', 10, 2],
    ['ZTALON_GUN', 'ACTION_TALON_GUN', 10, 5],
    ['ZCRYSTALL', 'ACTION_CRYSTALL_HEAL', 2, 4],
  ] as const)('%s applies %s inside its footprint', (type, action, hp, after) => {
    const { game, map, player, enemy } = fixture(type);
    const item = buildingOrders(game, at).find(b => b.order.actionId === action)!;
    expect(item.disabled).toBe(false);
    const target = buildingArea(game, item.order).find(p => p.x !== at.x || p.y !== at.y)!;
    const unit = map.addUnit('INFANTRY', hp < after ? player : enemy, target.x, target.y);
    unit.setHp(hp);
    map.vision.update();
    expect(game.performBuildingAction(at, action)).toBe(true);
    expect(unit.getHp()).toBe(after);
  });

  it('only aims the mortar on the map, spends luck on commitment and replays its splash damage', () => {
    const { game, map, building, enemy } = fixture('ZNEST_LEFT_MORTAR');
    const units = [3, 4].map(x => map.addUnit('INFANTRY', enemy, x, 8));
    map.vision.update();
    const history = startHistory(game);
    const luck = rng.getState();
    const { order } = buildingOrders(game, at)[0];
    expect(order.actionId).toBe('ACTION_NEST_MORTAR');
    expect(buildingArea(game, order).every(p => map.onMap(p.x, p.y))).toBe(true);
    expect(rng.getState()).toBe(luck);
    const finish = recordOrder(game, rng, order, history);
    expect(game.performBuildingAction(at, order.actionId)).toBe(true);
    finish();
    expect(units.map(u => u.getHp())).toEqual([5, 5]);
    expect(building.getFireCount()).toBe(0);
    const cursor = new ReplayCursor(fixture('ZNEST_LEFT_MORTAR').game, rng, history);
    expect(cursor.seek(1)).toBe(true);
    expect(snapshot(cursor.game)).toEqual(snapshot(game));
  });

  it('disables a charged cannon without a visible target', () => {
    const { game, building } = fixture('ZMINICANNON_E');
    expect(buildingOrders(game, at)[0]).toMatchObject({ label: 'Fire cannon', detail: 'No target', disabled: true });
    expect(building.getFireCount()).toBe(7);
  });
});
