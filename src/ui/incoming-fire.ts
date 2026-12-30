import type { Game } from '../game/game.ts';
import type { Strike } from '../game/save.ts';
import type { Unit } from '../host/unit.ts';
import { unitVisibleToViewer } from '../render/visibility.ts';

type Point = { x: number; y: number };

/**
 * Snapshot potential victims before resolution. A volley can hit several units
 * and destroyed units may already have left the map when the action returns.
 * The defensive player gets only what their own vision permits.
 */
export function incomingFire(
  game: Game, actor: Unit | null, origin: Point | null, human: (seat: number) => boolean,
  name: (id: string) => string,
): (inbox: Strike[][]) => void {
  const { currentPlayer: attacker, map } = game;
  const building = !actor && origin ? map.getTerrain(origin.x, origin.y).getBuilding() : null;
  const victims = map.units.filter(unit => attacker.isEnemyUnit(unit) && human(unit.getOwner().getPlayerID()))
    .map(unit => {
      const owner = unit.getOwner();
      return { unit, owner, hp: unit.getHp(), x: unit.x, y: unit.y,
        seen: !!origin && (actor ? actor.x === origin.x && actor.y === origin.y && unitVisibleToViewer(actor, owner)
          : !!building && owner.getFieldVisible(origin.x, origin.y)) };
    });
  return inbox => {
    for (const { unit, hp, owner, x, y, seen } of victims) {
      if (unit.getHp() >= hp) continue;
      let source = 'Hidden attacker';
      if (actor && origin && (seen || (map.units.includes(actor) && unitVisibleToViewer(actor, owner)))) {
        source = name(actor.getUnitID()) + ' from ' + name(map.getTerrain(actor.x, actor.y).getTerrainID());
      } else if (building && seen) source = name(building.getBuildingID());
      inbox[owner.getPlayerID()].push({
        x, y, target: name(unit.getUnitID()), source,
        loss: Math.round((hp - Math.max(0, unit.getHp())) * 10) / 10,
        destroyed: unit.getHp() <= 0,
      });
    }
  };
}
