import { apparentCanProduceAt } from '../ai/cw/visibility.ts';
import type { Game } from '../game/game.ts';
import type { Camera } from '../render/camera.ts';
import { buildingOrders } from './building-orders.ts';

type Point = { x: number; y: number };

/** A hidden occupant cannot leave a telltale hole in the list of bases. */
export function readyBases(game: Game): Point[] {
  const { map, currentPlayer: player } = game;
  const bases: Point[] = [];
  if (game.over) return bases;
  for (let y = 0; y < map.height; y++) for (let x = 0; x < map.width; x++) {
    const building = map.getTerrain(x, y).getBuilding();
    if (!building || building.getOwner() !== player) continue;
    if (building.canBuildUnits()) {
      if (apparentCanProduceAt(game, x, y) && game.buildOptions(building).some(option => option.affordable)) {
        bases.push({ x, y });
      }
    } else if (building.isProductionBuilding() && buildingOrders(game, { x, y }).some(item => !item.disabled)) {
      bases.push({ x, y });
    }
  }
  return bases;
}

export function centreOn(camera: Camera, point: Point, width: number, height: number) {
  camera.x = point.x * 16 + 8;
  camera.y = point.y * 16 + 8 - (camera.insets.top - camera.insets.bottom) / (2 * camera.scale);
  camera.clampTo(width * 16, height * 16);
}

/** Keep an already usable view. Otherwise favour a cluster of actionable tiles. */
export function focusTurn(camera: Camera, game: Game, choices: readonly Point[]) {
  if (game.over) return;
  const { map, currentPlayer: player } = game;
  const ready = [...choices];
  if (!ready.length) {
    // An unaffordable base or an HQ is still useful for orientation.
    for (let y = 0; y < map.height; y++) for (let x = 0; x < map.width; x++) {
      if (map.getTerrain(x, y).getBuilding()?.getOwner() === player) ready.push({ x, y });
    }
  }
  if (!ready.length || ready.some(p => camera.shows(p.x * 16 + 8, p.y * 16 + 8, 24))) return;
  const density = (p: Point) => ready.reduce((sum, q) =>
    sum + Number(Math.abs(p.x - q.x) <= 3 && Math.abs(p.y - q.y) <= 4), 0);
  let best = ready[0], score = 0;
  for (const point of ready) {
    const nearby = density(point);
    if (nearby > score) { best = point; score = nearby; }
  }
  centreOn(camera, best, map.width, map.height);
}
