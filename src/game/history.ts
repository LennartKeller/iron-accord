import { applyAction, type ActionDescriptor } from '../ai/actions.ts';
import type { Rng } from '../host/globals.ts';
import type { Unit } from '../host/unit.ts';
import type { Game } from './game.ts';
import { restore, snapshot, type GameState } from './snapshot.ts';

export interface Hit {
  seat: number;
  type: string;
  hp: number;
  /** Includes passengers lost with their transport. */
  losses: number;
  value: number;
}

export interface BattleEvent {
  day: number;
  seat: number;
  rng: number;
  action: ActionDescriptor;
  actor?: string;
  hits?: Hit[];
  spent?: number;
  deployed?: number;
  captured?: string;
}

export interface BattleHistory {
  version: 1;
  initial: GameState;
  /** A game from before recording was added starts at its first resumed position. */
  partial?: boolean;
  events: BattleEvent[];
}

export function startHistory(game: Game, partial = false): BattleHistory {
  return { version: 1, initial: snapshot(game), ...(partial ? { partial } : {}), events: [] };
}

const passengers = (unit: Unit): number => unit.loaded.reduce((n, cargo) => n + 1 + passengers(cargo), 0);

/**
 * Open a record around a real order. The caller only invokes finish on success.
 * No global Game hook is installed, so forecasts, speculative AI moves, and
 * half-completed menus can never write to the timeline.
 */
export function recordOrder(game: Game, rng: Rng, action: ActionDescriptor, history: BattleHistory) {
  const { map, currentPlayer: player } = game;
  const event: BattleEvent = { action, rng: rng.getState(), seat: game.currentPlayerIndex, day: game.day };
  const funds = player.funds;
  const oldCounter = map.getUnitUidCounter();
  if (action.kind === 'unit') event.actor = map.getUnitByUid(action.uid)?.getUnitID();
  if (action.kind === 'building') event.actor = map.getTerrain(action.at.x, action.at.y).getBuilding()?.getBuildingID();
  const units = map.units.map(unit => ({ unit, hp: unit.getHp(), count: passengers(unit) }));
  const capturing = action.kind === 'unit' && action.actionId === 'ACTION_CAPTURE'
    ? map.getTerrain(action.to.x, action.to.y).getBuilding() : null;
  const owner = capturing?.getOwner();

  return () => {
    if (action.kind !== 'endTurn' && player.funds < funds) event.spent = funds - player.funds;
    if (map.getUnitUidCounter() > oldCounter) {
      const built = map.units.filter(u => u.uid > oldCounter && u.getOwner() === player).length;
      if (built) event.deployed = built;
    }
    if (capturing && owner !== player && capturing.getOwner() === player) {
      event.captured = capturing.getBuildingID();
    }
    for (const { unit, hp, count } of units) {
      if (unit.getHp() >= hp) continue;
      if (action.kind === 'unit' && action.actionId === 'ACTION_JOIN' && action.uid === unit.uid) continue;
      const loss = Math.round((hp - Math.max(0, unit.getHp())) * 10) / 10;
      (event.hits ??= []).push({
        seat: unit.getOwner().getPlayerID(), type: unit.getUnitID(), hp: loss,
        losses: unit.getHp() <= 0 ? 1 + count : 0,
        value: Math.round(unit.getUnitCosts() * loss / 10),
      });
    }
    history.events.push(event);
  };
}

export interface BattleTotals {
  deployed: number;
  spent: number;
  lost: number;
  captured: number;
  start: number;
  held: number;
}

export function battleSummary(history: BattleHistory, final: GameState) {
  const properties = (state: GameState, seat: number) => state.buildings.filter(b => b.owner === seat).length;
  const totals: BattleTotals[] = final.players.map((_, seat) => ({
    deployed: 0, spent: 0, lost: 0, captured: 0,
    start: properties(history.initial, seat), held: properties(final, seat),
  }));
  const highlights: Array<{ index: number; score: number; event: BattleEvent }> = [];
  history.events.forEach((event, i) => {
    const row = totals[event.seat];
    row.spent += event.spent ?? 0;
    row.deployed += event.deployed ?? 0;
    if (event.captured) row.captured++;
    let score = event.captured === 'HQ' ? 100000 : event.captured ? 3000 : 0;
    for (const hit of event.hits ?? []) {
      totals[hit.seat].lost += hit.losses;
      score += hit.value + 2000 * hit.losses;
    }
    if (score > 0) highlights.push({ index: i + 1, score, event });
  });
  highlights.sort((a, b) => b.score - a.score || b.index - a.index);
  return { totals, highlights: highlights.slice(0, 5).sort((a, b) => a.index - b.index) };
}

/** A read-only viewer's private game, with bounded in-memory seek checkpoints. */
export class ReplayCursor {
  readonly game: Game;
  readonly history: BattleHistory;
  private readonly rng: Rng;
  private readonly checkpoints = new Map<number, GameState>();
  private position = 0;

  constructor(game: Game, rng: Rng, history: BattleHistory) {
    this.game = game;
    this.rng = rng;
    this.history = history;
    restore(game, history.initial);
  }

  get index() { return this.position; }
  get length() { return this.history.events.length; }
  get event() { return this.position ? this.history.events[this.position - 1] : undefined; }

  /** Move to the start of the adjacent turn, including completed games. */
  turn(direction: -1 | 1): number {
    if (direction === 1) {
      for (let i = this.index; i < this.length; i++) {
        if (this.history.events[i].action.kind === 'endTurn') return i + 1;
      }
      return this.length;
    }
    for (let i = this.index - 2; i >= 0; i--) {
      if (this.history.events[i].action.kind === 'endTurn') return i + 1;
    }
    return 0;
  }

  /** Allow the UI to yield between chunks when skipping a long battle. */
  seek(requested: number, budget = Infinity): boolean {
    const target = Math.max(0, Math.min(this.length, Math.trunc(requested)));
    let nearest = this.position <= target ? this.position : 0;
    for (const index of this.checkpoints.keys()) if (index <= target && index > nearest) nearest = index;
    if (nearest !== this.position) {
      restore(this.game, this.checkpoints.get(nearest) ?? this.history.initial);
      this.position = nearest;
    }
    while (this.position < target && budget-- > 0) {
      const { rng, action, day, seat } = this.history.events[this.position];
      this.rng.setState(rng);
      if (this.game.day !== day || this.game.currentPlayerIndex !== seat || !applyAction(this.game, action)) {
        throw Error(`Replay diverged at order ${this.position + 1}`);
      }
      this.game.clearSelection();
      this.game.checkGameOver();
      this.position++;
      if (this.position % 32 === 0) {
        this.checkpoints.set(this.position, snapshot(this.game));
        if (this.checkpoints.size > 16) this.checkpoints.delete(this.checkpoints.keys().next().value!);
      }
    }
    return this.position === target;
  }
}
