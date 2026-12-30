import type { ActionDescriptor } from '../ai/actions.ts';
import type { Game } from '../game/game.ts';
import { computeMovementRange, pathTo } from '../game/pathfinding.ts';
import type { Unit } from '../host/unit.ts';
import type { Player } from '../host/player.ts';
import { unitVisibleToViewer } from '../render/visibility.ts';
import type { LiveUnit, SceneRenderer } from '../render/renderer.ts';

type Point = { x: number; y: number };
export interface ActionFeedback {
  movement?: { uid: number; path: Point[]; unit: LiveUnit };
  shot?: { from: Point; target: Point; actor?: LiveUnit; defender?: LiveUnit; counter: boolean };
  effects: Array<Point & { text: string; color: string }>;
}

const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

function shotTarget(order?: ActionDescriptor) {
  if (order?.kind !== 'unit' && order?.kind !== 'building') return;
  if (order.kind === 'unit' && order.actionId === 'ACTION_FIRE') return order.target;
  if (order.actionId !== 'ACTION_CANNON_FIRE' && order.actionId !== 'ACTION_MISSILE') return;
  return order.steps?.find(step => typeof step !== 'string');
}

/** Capture only information already visible to the viewer, before rules execute. */
export function captureFeedback(game: Game, visible: LiveUnit[], mover: Unit | null, to: Point | null,
  order?: ActionDescriptor, viewer: Player | null = null) {
  const units = visible.map(sprite => {
    const unit = sprite.uid === undefined ? null : game.map.getUnitByUid(sprite.uid);
    return { sprite, unit, hp: unit?.getHp() ?? 0 };
  });
  const moving = mover && units.find(entry => entry.unit === mover);
  const target = shotTarget(order);
  const seen = (p: Point) => !viewer || viewer.getFieldVisible(p.x, p.y);
  const defender = target && visible.find(unit => same(unit, target));
  const witnessed = to && target && seen(to) && seen(target)
    && (moving || order?.kind === 'building')
    && (defender || !game.map.getUnitAt(target.x, target.y));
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
      if (unit === mover && order?.kind === 'unit' && order.actionId === 'ACTION_JOIN') continue;
      const loss = Math.round((hp - Math.max(0, unit.getHp())) * 10) / 10;
      effects.push({ x: unit.x, y: unit.y, text: `−${loss} HP`, color: '#ff8a80' });
    }
    const feedback: ActionFeedback = { movement, effects };
    if (witnessed && to && target && (!mover || same(mover, to))) {
      feedback.shot = {
        from: to, target, actor: moving?.sprite, defender,
        counter: !!(defender && moving && mover && order?.kind === 'unit' && order.actionId === 'ACTION_FIRE'
          && mover.getHp() < moving.hp),
      };
    }
    return feedback;
  };
}

/** Animate only routes and effects that the chosen seat can witness. */
export function animateFeedback(
  game: Game, renderer: SceneRenderer, viewer: Player | null, feedback: ActionFeedback,
  cue?: (text: string) => void,
) {
  const { movement, shot } = feedback;
  const now = performance.now();
  const seen = (p: Point) => {
    if (!viewer) return true;
    if (!viewer.getFieldVisible(p.x, p.y)) return false;
    const occupant = game.map.getUnitAt(p.x, p.y);
    return !occupant || unitVisibleToViewer(occupant, viewer);
  };
  const visible = movement && (!viewer || movement.unit.owner === viewer.getPlayerID()
    || (renderer.liveUnits?.some(unit => unit.uid === movement.uid)
        && movement.path.every(point => viewer.getFieldVisible(point.x, point.y))));
  const duration = visible && movement ? renderer.animateMove(movement.uid, movement.path, movement.unit, now) : 0;
  let impact = duration, counter = duration;
  const firing = shot && (!movement || visible) && seen(shot.from) && seen(shot.target);
  if (shot && firing) {
    impact = renderer.shoot(shot.from, shot.target, duration, now);
    renderer.burst(shot.target, impact, now);
    if (shot.defender) renderer.holdUnit(shot.defender, impact, now);
    counter = shot.counter ? renderer.shoot(shot.target, shot.from, impact, now) : impact;
    if (shot.actor) renderer.holdUnit({ ...shot.actor, ...shot.from }, counter, now);
  }
  for (const effect of feedback.effects) {
    if (!seen(effect)) continue;
    const delay = shot && same(effect, shot.from) ? counter : impact;
    if (effect.text.endsWith(' HP') && !(shot && firing && same(effect, shot.target))) {
      renderer.burst(effect, delay, now);
    }
    if (effect.text.startsWith('CAPTURE')) {
      renderer.raiseFlag(effect, game.currentPlayerIndex, delay, now);
    }
    renderer.addEffect(effect.x, effect.y, effect.text, effect.color, delay, now);
    cue?.(effect.text);
  }
}
