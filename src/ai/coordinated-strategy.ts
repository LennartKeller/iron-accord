import type { Game } from '../game/game.ts';
import { computeMovementRange, key } from '../game/pathfinding.ts';
import type { BuildingHost, Unit } from '../host/index.ts';
import type { ActionDescriptor } from './actions.ts';
import { buildThreatMap, isCapturable } from './evaluate.ts';
import { isKnownBuilding, visibleUnitAt } from './cw/visibility.ts';

type Point = { x: number; y: number };
const distance = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

/**
 * Take a newly cleared property before ordinary attacks spend the infantry.
 * Also make space when one of our own vehicles is sitting on a capture site.
 * This issues only the first order. The next decision must check occupancy,
 * remaining movement, visibility and the hosted capture script again.
 */
export function claimObjective(game: Game, breach?: Point): ActionDescriptor | null {
  const { currentPlayer: player, map } = game;
  const infantry = player.units.filter(unit => !unit.hasMoved && unit.canCapture()
    && unit.getHp() > 0 && !unit.getCapturePoints());
  if (!infantry.length) return null;
  const goals: BuildingHost[] = [];
  for (let y = 0; y < map.height; y++) for (let x = 0; x < map.width; x++) {
    const b = map.getTerrain(x, y).getBuilding();
    if (!b || !isKnownBuilding(b, player) || !isCapturable(b)) continue;
    // Let the offensive planner assign defenders before it spends the only
    // infantry in range on an unrelated capture.
    if (b.getOwner() === player && b.isHq()) {
      const invader = visibleUnitAt(map, player, x, y);
      if (invader && player.isEnemyUnit(invader) && invader.canCapture()) return null;
    }
    if (b.getOwner() && !player.isEnemy(b.getOwner())) continue;
    const occupant = visibleUnitAt(map, player, x, y);
    const opened = breach && breach.x === x && breach.y === y;
    if (!opened && !b.isHq() && !b.isProductionBuilding()) continue;
    if (occupant && (occupant.getOwner() !== player || occupant.hasMoved || occupant.getCapturePoints())) continue;
    goals.push(b);
  }
  goals.sort((a, b) => Number(b.isHq()) - Number(a.isHq())
    || Number(b.getOwner() !== null) - Number(a.getOwner() !== null));
  for (const goal of goals) {
    const { x, y } = goal.getPosition();
    const occupant = visibleUnitAt(map, player, x, y);
    const candidates = infantry.filter(unit => distance(unit, { x, y }) <= unit.getMovementpoints())
      .sort((a, b) => b.getHp() - a.getHp() || distance(a, { x, y }) - distance(b, { x, y }));
    for (const unit of candidates) {
      if (occupant && occupant.canCapture() && occupant !== unit) continue;
      const here = unit.getTerrain()?.getBuilding();
      if (here && here !== goal && isCapturable(here)
        && (!here.getOwner() || player.isEnemy(here.getOwner())) && !goal.isHq()) continue;
      const tile = computeMovementRange(map, unit).tiles.get(key(x, y));
      if (!tile) continue;
      if (tile.canStop) {
        if (game.probeAction('ACTION_CAPTURE', unit, { x, y }).kind !== 'done') continue;
        return { kind: 'unit', uid: unit.uid, actionId: 'ACTION_CAPTURE', to: { x, y } };
      }
      if (occupant) {
        const clear = clearObjective(game, occupant);
        if (clear) return clear;
        break;
      }
    }
  }
  return null;
}

/** Leave an exit for the infantry without giving an enemy a free shot. */
function clearObjective(game: Game, unit: Unit): ActionDescriptor | null {
  if (!unit.hasAction('ACTION_WAIT') || game.attackTargets(unit, unit).length > 0) return null;
  const { map, currentPlayer: self } = game;
  const threat = buildThreatMap(game, self);
  const exits = [...computeMovementRange(map, unit).tiles.values()].filter(tile => {
    if (!tile.canStop || !tile.cost || threat.at(tile.x, tile.y)) return false;
    const b = map.getTerrain(tile.x, tile.y).getBuilding();
    return !b || !isKnownBuilding(b, self);
  });
  exits.sort((a, b) => a.cost - b.cost || unit.getTerrainDefense(b.x, b.y) - unit.getTerrainDefense(a.x, a.y));
  for (const { x, y } of exits) {
    if (game.probeAction('ACTION_WAIT', unit, { x, y }).kind === 'done') {
      return { kind: 'unit', uid: unit.uid, actionId: 'ACTION_WAIT', to: { x, y } };
    }
  }
  return null;
}

/**
 * A line of tanks can only use four adjoining tiles. Give a developed army
 * enough indirect fire to reach past its own screen. Leave the initial capture
 * race, specialist counters and the rest of each day's budget to NormalAi.
 */
export function reinforcements(own: readonly Unit[], visible: readonly Unit[]): string[] {
  const size = own.length;
  if (size < 6) return [];
  const count = (...ids: string[]) => own.filter(unit => ids.includes(unit.getUnitID())).length;
  if (visible.some(unit => unit.getUnitID() === 'BOMBER' || unit.getUnitID() === 'K_HELI')
      && !count('FLAK', 'FIGHTER', 'MISSILE')) return ['FLAK'];
  if (!own.some(unit => unit.canCapture())) return ['MOTORBIKE', 'INFANTRY'];
  const armour = count('HEAVY_TANK', 'MEGATANK', 'NEOTANK');
  const rockets = count('ROCKETTHROWER');
  const support = rockets + count('ARTILLERY', 'ANTITANKCANNON');
  const wanted: string[] = [];
  // A large army can use air support to bypass queues at bridges and mountain passes.
  const air = count('BOMBER', 'K_HELI', 'DUSTER');
  if (size >= 18 && air < Math.floor(size / 4)) {
    if (visible.some(unit => unit.getUnitID() === 'FIGHTER') && !count('FIGHTER')) wanted.push('FIGHTER');
    wanted.push('BOMBER', 'K_HELI', 'DUSTER');
  }
  if (size >= 16 && rockets < Math.floor(size / 12)) wanted.push('ROCKETTHROWER');
  if (armour < Math.ceil(size / 5)) wanted.push('MEGATANK', 'HEAVY_TANK');
  if (support < Math.floor(size / 5)) wanted.push('ANTITANKCANNON', 'ARTILLERY');
  return wanted;
}
