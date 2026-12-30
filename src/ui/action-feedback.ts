import type { Game } from '../game/game.ts';
import { computeMovementRange, pathTo } from '../game/pathfinding.ts';
import type { Unit } from '../host/unit.ts';
import type { Player } from '../host/player.ts';
import { unitVisibleToViewer } from '../render/visibility.ts';
import type { LiveUnit, SceneRenderer } from '../render/renderer.ts';

type Point = { x: number; y: number };
export interface ActionFeedback {
  movement?: { uid: number; path: Point[]; unit: LiveUnit };
  effects: Array<Point & { text: string; color: string }>;
}

/** Capture only information already visible to the viewer, before rules execute. */
export function captureFeedback(game: Game, visible: LiveUnit[], mover: Unit | null, to: Point | null) {
  const units = visible.map(sprite => {
    const unit = sprite.uid === undefined ? null : game.map.getUnitByUid(sprite.uid);
    return { sprite, unit, hp: unit?.getHp() ?? 0 };
  });
  const moving = units.find(entry => entry.unit === mover);
  const route = moving && mover && to
    ? pathTo(computeMovementRange(game.map, mover), to.x, to.y).map(({ x, y }) => ({ x, y })) : [];
  const owner = to ? game.map.getTerrain(to.x, to.y)?.getBuilding()?.getOwnerID() : undefined;
  // Moving resets progress, even when starting the same work on another tile.
  const progress = mover && to && mover.x === to.x && mover.y === to.y ? mover.getCapturePoints() : 0;
  return (): ActionFeedback => {
    const effects: ActionFeedback['effects'] = [];
    let movement: ActionFeedback['movement'];
    if (moving && mover && to) {
      const last = route.findIndex(point => point.x === mover.x && point.y === mover.y);
      if (last > 0) movement = { uid: mover.uid, path: route.slice(0, last + 1), unit: moving.sprite };
      const trapped = mover.hasMoved && (mover.x !== to.x || mover.y !== to.y)
        && game.map.units.includes(mover);
      const building = game.map.getTerrain(to.x, to.y)?.getBuilding();
      const built = owner === undefined ? building?.getBuildingID() : undefined;
      if (trapped) effects.push({ x: mover.x, y: mover.y, text: 'TRAP!', color: '#ffc857' });
      else if (built === 'TEMPORARY_AIRPORT' || built === 'TEMPORARY_HARBOUR') {
        const name = built === 'TEMPORARY_AIRPORT' ? 'AIRFIELD' : 'HARBOUR';
        effects.push({ ...to, text: name + ' BUILT', color: '#85e5ac' });
      } else if (owner !== undefined && building && building.getOwnerID() !== owner) {
        effects.push({ ...to, text: 'CAPTURED', color: '#85e5ac' });
      } else if (mover.getCapturePoints() > progress) {
        effects.push({ ...to, text: `${mover.canCapture() ? 'CAPTURE' : 'BUILD'} ${mover.getCapturePoints()}/20`, color: '#85e5ac' });
      }
    }
    for (const { sprite, unit, hp } of units) {
      if (!unit || unit.getHp() >= hp) continue;
      const loss = Math.round((hp - Math.max(0, unit.getHp())) * 10) / 10;
      effects.push({ x: unit.x, y: unit.y, text: `−${loss} HP`, color: '#ff8a80' });
    }
    return { movement, effects };
  };
}

/** Animate only routes and effects that the chosen seat can witness. */
export function animateFeedback(
  game: Game, renderer: SceneRenderer, viewer: Player | null, feedback: ActionFeedback,
  cue?: (text: string) => void,
) {
  const { movement } = feedback;
  const visible = movement && (!viewer || movement.unit.owner === viewer.getPlayerID()
    || (renderer.liveUnits?.some(unit => unit.uid === movement.uid)
        && movement.path.every(point => viewer.getFieldVisible(point.x, point.y))));
  const duration = visible && movement ? renderer.animateMove(movement.uid, movement.path, movement.unit) : 0;
  for (const effect of feedback.effects) {
    if (viewer && !viewer.getFieldVisible(effect.x, effect.y)) continue;
    const occupant = game.map.getUnitAt(effect.x, effect.y);
    if (occupant && !unitVisibleToViewer(occupant, viewer)) continue;
    renderer.addEffect(effect.x, effect.y, effect.text, effect.color, duration);
    cue?.(effect.text);
  }
}
