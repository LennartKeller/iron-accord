import type { Game } from '../game/game.ts';
import { GameEnums, type Unit, type Player } from '../host/index.ts';
import type { Rng } from '../host/globals.ts';
import type { Scene } from '../maps/scene.ts';
import { liveTerrain } from '../maps/live-terrain.ts';
import { resolveBuildingSprites, resolveUnitSprites } from '../maps/loadmap.ts';
import type { SceneRenderer } from './renderer.ts';
import type { SpriteStore } from './sprites.ts';
import { unitVisibleToViewer } from './visibility.ts';

/** Use the exact same art, badges and visibility on the board and in replays. */
export function boardView(renderer: SceneRenderer, sprites: SpriteStore) {
  let lastMap: Game['map'] | undefined, version = -1;
  return (game: Game, scene: Scene, rng: Rng, viewer: Player | null, dimSpent = true, overlay = false) => {
    const { map } = game;
    const luck = rng.getState();
    try {
      if (renderer.scene && (lastMap !== map || version !== map.boardVersion)) {
        map.spriteIndex = sprites;
        const tiles = liveTerrain(scene, renderer.scene, map);
        if (tiles !== renderer.scene) void renderer.refreshTerrain(tiles);
        lastMap = map;
        version = map.boardVersion;
      }
      resolveArt(game, scene, renderer, viewer, dimSpent, overlay);
    } finally {
      // Art scripts can pick random variants. Viewing must not spend battle luck.
      rng.setState(luck);
    }
  };
}

function resolveArt(
  game: Game, scene: Scene, renderer: SceneRenderer, viewer: Player | null, dimSpent: boolean, overlay: boolean,
) {
  const { registry } = game;
  const fog = game.map.getGameRules().getFogMode() !== GameEnums.Fog_Off;
  resolveBuildingSprites(game.map, registry);

  const buildings: NonNullable<typeof renderer.liveBuildings> = [];
  for (let y = 0; y < game.map.height; y++) {
    for (let x = 0; x < game.map.width; x++) {
      const building = game.map.getTerrain(x, y).getBuilding();
      if (!building) continue;
      // A shrouded tile shows nothing at all; fogged tiles still show terrain.
      // A null viewer is the omniscient observer, which is shrouded nowhere.
      if (fog && viewer
          && viewer.getFieldVisibleType(x, y) === GameEnums.VisionType_Shrouded) continue;

      const ownerId = building.getOwnerID();
      const table = ownerId >= 0 ? scene.players[ownerId]?.colorTable : undefined;
      buildings.push({
        x, y, owner: ownerId,
        sprites: building.sprites.map(sprite => ({
          id: sprite.id,
          table: sprite.id.endsWith('+mask') ? table : (sprite.palette || undefined),
        })),
      });
    }
  }
  renderer.liveBuildings = buildings;

  // Sprites come from the unit scripts, not the scene: a freshly built unit type
  // is not in the scene's palette and would otherwise render as nothing.
  resolveUnitSprites(game.map, registry);

  renderer.liveUnits = game.map.units
    // Visibility includes status stealth even when map fog is switched off.
    .filter(unit => unitVisibleToViewer(unit, viewer))
    .map(unit => {
      const table = scene.players[unit.getOwner().getPlayerID()]?.colorTable;
      const type = unit.getUnitType();
      return {
        uid: unit.uid, x: unit.x, y: unit.y, id: unit.getUnitID(),
        owner: unit.getOwner().getPlayerID(),
        trail: type === GameEnums.UnitType_Ground ? 'dust'
          : type === GameEnums.UnitType_Naval || type === GameEnums.UnitType_Hovercraft ? 'wake' : undefined,
        hasMoved: dimSpent && unit.hasMoved,
        sprites: unit.sprites.map(sprite => ({
          id: sprite.id,
          table: sprite.id.endsWith('+mask') ? table : undefined,
        })),
        badges: badgesFor(unit),
      };
    });
  renderer.fog = fog && viewer ? game.map.vision.gridFor(viewer) : null;
  renderer.visionOverlay = fog && !viewer && overlay ? game.map.vision.gridFor(game.currentPlayer) : null;
}

/**
 * Status icons for a unit, matching what the desktop client shows: the HP digit
 * when damaged, and markers for the conditions that change what a unit can do.
 */
function badgesFor(unit: Unit): { hp?: number; icons: string[] } {
  const icons: string[] = [];
  const hp = Math.ceil(unit.getHp());

  // Thirds are the thresholds the player actually cares about — below a third
  // of capacity a unit is one or two turns from being useless.
  if (unit.maxFuel > 0 && unit.fuel <= unit.maxFuel / 3) icons.push('fuel');
  if (unit.weapon1ID && unit.maxAmmo1 > 0 && unit.ammo1 <= unit.maxAmmo1 / 3) icons.push('ammo');
  if (unit.getCapturePoints() > 0) icons.push(unit.canCapture() ? 'capture' : 'build');
  if (unit.getLoadedUnitCount() > 0) icons.push('transport');

  return { hp: hp < 10 ? hp : undefined, icons };
}
