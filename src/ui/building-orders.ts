import type { ActionDescriptor } from '../ai/actions.ts';
import type { Game } from '../game/game.ts';

export type BuildingOrder = Extract<ActionDescriptor, { kind: 'building' }>;
export type Point = { x: number; y: number };

const labels: Record<string, string> = {
  ACTION_CANNON_FIRE: 'Fire cannon',
  ACTION_LASER_FIRE: 'Fire laser',
  ACTION_DEATHRAY_FIRE: 'Fire death ray',
  ACTION_CRYSTALL_HEAL: 'Heal units',
  ACTION_NEST_MORTAR: 'Fire mortar',
  ACTION_NEST_LASER: 'Fire laser',
  ACTION_TALON_GUN: 'Fire gun',
  ACTION_NEST_FACTORY_DOOR: 'Deploy unit',
  ACTION_BLACKHOLEFACTORY_DOOR1: 'Deploy at door 1',
  ACTION_BLACKHOLEFACTORY_DOOR2: 'Deploy at door 2',
  ACTION_BLACKHOLEFACTORY_DOOR3: 'Deploy at door 3',
};
export function orderName(game: Game, actionId: string): string {
  return labels[actionId] ?? game.registry[actionId]?.getActionText?.(game.map)
    ?? actionId.replace(/^ACTION_/, '').replaceAll('_', ' ').toLowerCase();
}

/** Tile used by each special factory script, relative to its lower-right corner. */
export function deploymentTile({ actionId, at }: BuildingOrder): Point | undefined {
  if (actionId === 'ACTION_NEST_FACTORY_DOOR') return at;
  const door = /^ACTION_BLACKHOLEFACTORY_DOOR([123])$/.exec(actionId);
  if (door) return { x: at.x + Number(door[1]) - 3, y: at.y + 1 };
}

/** Show the footprint of an area command without inspecting units inside it. */
export function buildingArea(game: Game, order: BuildingOrder): Point[] {
  const { actionId, at } = order;
  if (actionId === 'ACTION_CANNON_FIRE' || deploymentTile(order)) return [];
  const building = game.map.getTerrain(at.x, at.y).getBuilding();
  if (!building) return [];
  const offset = building.getActionTargetOffset();
  return (building.getActionTargetFields() ?? []).map(point => ({
    x: at.x + offset.x + point.x, y: at.y + offset.y + point.y,
  })).filter(point => game.map.onMap(point.x, point.y));
}

/** Probe the same script and inputs as execution. No pick can spend a shot. */
export function buildingOrders(game: Game, at: Point) {
  const b = game.map.getTerrain(at.x, at.y).getBuilding();
  if (game.over || !b || b.getOwner() !== game.currentPlayer) return [];
  return b.getActionList().filter(id => id !== 'ACTION_BUILD_UNITS').map(actionId => {
    const order: BuildingOrder = { kind: 'building', at: { x: at.x, y: at.y }, actionId, steps: [] };
    const step = game.probeBuildingAction(at, actionId);
    const disabled = step.kind === 'invalid' || (step.kind === 'field' && !step.fields.length)
      || (step.kind === 'menu' && !step.entries.length);
    let detail = '';
    if (actionId === 'ACTION_CANNON_FIRE') {
      const remaining = b.getFireCount();
      detail = remaining < 1 ? 'Recharging' : disabled ? 'No target' : `${remaining} shot${remaining === 1 ? '' : 's'}`;
    } else if (disabled) detail = 'Unavailable';
    else if (actionId === 'ACTION_NEST_MORTAR') detail = 'Auto-aim';
    else if (actionId === 'ACTION_LASER_FIRE' || actionId === 'ACTION_NEST_LASER') detail = 'Hits both sides';
    return { label: orderName(game, actionId), detail, disabled, order };
  });
}
