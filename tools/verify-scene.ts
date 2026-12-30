import assert from 'node:assert/strict';
import type { Scene } from '../src/maps/scene.ts';
import type { GameMap, Unit, Terrain } from '../src/host/index.ts';
import { gameMapFromScene } from '../src/game/fromscene.ts';
import { sceneConfig } from '../src/game/config.ts';

const cargo = (unit: Unit): unknown => [
  unit.getUnitID(), unit.getOwner().getPlayerID(), unit.x, unit.y, unit.hp,
  unit.ammo1, unit.ammo2, unit.fuel, unit.rank, unit.hasMoved, unit.hidden,
  unit.getCapturePoints(), unit.loaded.map(cargo),
];

function checkTile(a: Terrain, b: Terrain): void {
  assert.equal(a.terrainID, b.terrainID);
  assert.equal(a.hp, b.hp);
  assert.equal(a.palette, b.palette);
  assert.equal(a.building?.getBuildingID(), b.building?.getBuildingID());
  assert.equal(a.building?.getOwnerID(), b.building?.getOwnerID());
  assert.equal(a.building?.hp, b.building?.hp);
  assert.equal(a.building?.fireCount, b.building?.fireCount);
  assert.equal(!!a.baseTerrain, !!b.baseTerrain);
  if (a.baseTerrain && b.baseTerrain) checkTile(a.baseTerrain, b.baseTerrain);
}

/** Run on every serialized scene in build:data, including on clean checkouts. */
export function verifyScene(source: GameMap, scene: Scene): void {
  const live = gameMapFromScene(scene, source.registry, sceneConfig(scene));
  assert.equal(source.width, live.width);
  assert.equal(source.height, live.height);
  assert.equal(source.players.length, live.players.length);
  // Optional overlays can be absent, but no opening tile, unit or building
  // should silently disappear between the host and the browser.
  assert.equal(scene.tileSprites.length, source.width * source.height);
  scene.tileSprites.forEach((layers, i) => {
    if (!layers.length) assert.fail(`Missing terrain art at ${i % source.width},${Math.floor(i / source.width)}`);
  });
  for (const piece of [...scene.buildings, ...scene.units]) {
    if (!piece.sprites.length) assert.fail(`Missing ${piece.id} art at ${piece.x},${piece.y}`);
  }
  source.players.forEach((player, index) => {
    const seat = live.players[index];
    assert.equal(player.funds, seat.funds);
    assert.equal(player.isDefeated, seat.isDefeated);
    assert.equal(player.getArmy(), seat.getArmy());
    source.players.forEach((other, j) => {
      assert.equal(player.team === other.team, seat.team === live.players[j].team);
    });
  });
  assert.deepEqual(source.units.map(cargo), live.units.map(cargo));
  for (let y = 0; y < live.height; y++) for (let x = 0; x < live.width; x++) {
    checkTile(source.getTerrain(x, y), live.getTerrain(x, y));
  }
}
