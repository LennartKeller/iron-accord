import type { BattleEvent } from '../game/history.ts';
import { fogViewerIndex, type Game } from '../game/game.ts';
import type { SavedGame } from '../game/save.ts';
import type { Player } from '../host/player.ts';
import { unitVisibleToViewer } from '../render/visibility.ts';
import { deploymentTile, type Point } from './building-orders.ts';
import { displayName } from './display-name.ts';

/** Only spectators and completed games can switch perspectives. */
export function replaySeat(save: SavedGame): number | null {
  const { config, state } = save;
  if (state.over || config.seats.every(seat => seat.controller === 'ai')) return null;
  return fogViewerIndex(state.currentPlayerIndex, state.players.length,
    index => config.seats[index].controller === 'human', index => state.players[index].isDefeated);
}

function destination({ action }: BattleEvent): Point | undefined {
  if (action.kind === 'endTurn') return;
  if (action.kind === 'build') return action.at;
  const field = action.steps?.slice().reverse().find(step => typeof step !== 'string');
  return action.kind === 'unit' ? action.target ?? field ?? action.to : field ?? deploymentTile(action) ?? action.at;
}

const visible = (point: Point, viewer: Player) => viewer.getFieldVisible(point.x, point.y);

function sourceVisible(game: Game, { action, seat }: BattleEvent, viewer: Player) {
  if (seat === viewer.getPlayerID() || action.kind === 'endTurn') return true;
  if (action.kind === 'building') return visible(action.at, viewer);
  const unit = action.kind === 'build' ? game.map.getUnitAt(action.at.x, action.at.y)
    : game.map.getUnitByUid(action.uid);
  return unit && unitVisibleToViewer(unit, viewer);
}

export function description(event: BattleEvent, viewer: Player | null = null, registry?: Game['registry']) {
  const { action, actor, captured, hits } = event;
  const label = (id: string) => displayName(id, registry);
  if (action.kind === 'endTurn') return 'P' + (event.seat + 1) + ' ended the turn';
  if (action.kind === 'build') return 'Deployed ' + label(action.unitId);
  const parts: string[] = [];
  if (actor) parts.push(label(actor));
  if (action.kind === 'building' && deploymentTile(action)) {
    const type = action.steps?.[0];
    parts.push(typeof type === 'string' && (!viewer || viewer.getPlayerID() === event.seat)
      ? 'Deployed ' + label(type) : 'Deployed a unit');
  } else {
    parts.push(captured ? 'Captured ' + label(captured) : displayName(action.actionId));
  }
  // A splash attack can damage an unseen unit even on an otherwise clear tile.
  for (const hit of hits ?? []) {
    if (viewer && hit.seat !== viewer.getPlayerID()) continue;
    parts.push(label(hit.type) + (hit.losses ? ' destroyed' : ' −' + hit.hp + ' HP'));
  }
  return parts.join(' · ');
}

/** Apply the board's visibility to the caption and camera as well. */
export function replayOrder(game: Game, event: BattleEvent, viewer: Player | null) {
  if (viewer && !sourceVisible(game, event, viewer)) return { text: 'Hidden order', point: undefined };
  let point = destination(event);
  if (point && viewer && !visible(point, viewer)) point = undefined;
  return { text: description(event, viewer, game.registry), point };
}
