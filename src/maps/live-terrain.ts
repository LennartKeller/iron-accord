import type { GameMap, Terrain } from '../host/index.ts';
import { resolveTile } from './loadmap.ts';
import { terrainAt, type Scene, type SceneSpriteRef } from './scene.ts';

function intern(values: string[], id: string): number {
  const index = values.indexOf(id);
  return index < 0 ? values.push(id) - 1 : index;
}

/**
 * Reuse the authored art except at replacements and their autotiled neighbours.
 * Rebuilding from the original also restores exactly the original variants on
 * undo. Never mutate the scene embedded in a save or a replay.
 */
export function liveTerrain(original: Scene, current: Scene, map: GameMap): Scene {
  const changed: number[] = [];
  let repaint = false;
  for (let y = 0; y < map.height; y++) for (let x = 0; x < map.width; x++) {
    const id = map.getTerrain(x, y).terrainID;
    if (terrainAt(current, x, y) !== id) repaint = true;
    if (terrainAt(original, x, y) !== id) changed.push(y * map.width + x);
  }
  if (!repaint) return current;
  if (!changed.length) return original;
  const scene: Scene = { ...original, spriteIds: original.spriteIds.slice(),
    terrainIds: original.terrainIds.slice(), terrain: original.terrain.map(row => row.slice()),
    tileSprites: original.tileSprites.slice() };
  const affected = new Set<number>();
  for (const index of changed) {
    const x = index % map.width, y = Math.floor(index / map.width);
    scene.terrain[y][x] = intern(scene.terrainIds, map.getTerrain(x, y).terrainID);
    for (let dy = y - 1; dy <= y + 1; dy++) for (let dx = x - 1; dx <= x + 1; dx++) {
      if (map.onMap(dx, dy)) affected.add(dy * map.width + dx);
    }
  }
  const collect = (field: Terrain, refs: SceneSpriteRef[]) => {
    if (field.baseTerrain) collect(field.baseTerrain, refs);
    for (const sprite of field.sprites) {
      if (map.spriteIndex && !map.spriteExists(sprite.id)) continue;
      refs.push([intern(scene.spriteIds, sprite.id), scene.tables.indexOf(sprite.palette)]);
    }
  };
  for (const index of affected) {
    const field = map.getTerrain(index % map.width, Math.floor(index / map.width));
    resolveTile(field, map.registry, map);
    const refs: SceneSpriteRef[] = [];
    collect(field, refs);
    if (refs.length || terrainAt(original, field.x, field.y) !== field.terrainID) scene.tileSprites[index] = refs;
  }
  return scene;
}
