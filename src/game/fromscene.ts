import { GameMap, BuildingHost } from '../host/index.ts';
import type { ScriptRegistry } from '../scripts/types.ts';
import { buildTerrain, buildUnit } from '../maps/loadmap.ts';
import type { Scene } from '../maps/scene.ts';
import { FOG_MODES, type GameConfig } from '../game/config.ts';

/**
 * Builds a live host GameMap from a render-ready Scene.
 *
 * The client never sees the binary `.map`; the offline build already resolved
 * terrain, buildings, players and starting units, so this rehydrates those into
 * real host objects that the Commander Wars scripts can run against.
 *
 * Share the map loader for terrain underlays, supplies and passengers. Older
 * scenes kept only the topmost terrain, unit type and health.
 */
export function gameMapFromScene(
  scene: Scene,
  registry: ScriptRegistry,
  config?: GameConfig,
): GameMap {
  const map = new GameMap(scene.width, scene.height, scene.terrainIds[0] ?? 'PLAINS', registry);
  map.mapFlags = scene.mapFlags ?? 0;

  if (config) {
    map.getGameRules().setFogMode(FOG_MODES[config.fog]);
    map.getGameRules().unitLimit = config.unitLimit;
  }

  scene.players.forEach((player, index) => {
    const seat = config?.seats[index];
    const created = map.addPlayer(seat?.army ?? player.army);
    created.team = seat?.team ?? player.team;
    created.color = player.color;
    // The map's authored funds are the baseline; config overrides them only when
    // the player actually set something.
    created.funds = config && !config.mapFunds ? config.startingFunds : (player.funds ?? 0);
    created.isDefeated = player.defeated ?? false;
    created.fundsModifier = config?.fundsModifier ?? 1;
  });

  for (let y = 0; y < scene.height; y++) {
    for (let x = 0; x < scene.width; x++) {
      const index = scene.terrain[y][x];
      const details = scene.terrainDetails?.[index];
      const terrainID = scene.terrainIds[index];
      const tile = details?.terrainID === terrainID ? details
        : { terrainID, hp: -1, palette: '', baseTerrain: null };
      map.setTerrain(x, y, buildTerrain(map, tile, x, y));
    }
  }

  for (const building of scene.buildings) {
    const owner = building.owner >= 0 ? map.getPlayer(building.owner) ?? null : null;
    const host = new BuildingHost(map, building.id, owner);
    const terrain = map.getTerrain(building.x, building.y);
    host.setTerrain(terrain);
    terrain.building = host;
    host.init();
    if (building.hp !== undefined) host.hp = building.hp;
    if (building.fireCount !== undefined) host.fireCount = building.fireCount;
  }

  for (const unit of scene.units) {
    if (unit.start) {
      buildUnit(map, { ...unit.start, unitID: unit.id, playerID: unit.owner, hp: unit.hp }, unit.x, unit.y);
    } else {
      const owner = map.getPlayer(unit.owner);
      if (owner) map.addUnit(unit.id, owner, unit.x, unit.y).setHp(unit.hp);
    }
  }

  return map;
}
