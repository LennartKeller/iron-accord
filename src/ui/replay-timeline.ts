import type { BattleEvent, Hit } from '../game/history.ts';
import type { BoardLabel } from '../render/effects.ts';

export interface Moment {
  order: number;
  day: number;
  seat: number;
  actor?: string;
  captured?: string;
  hit?: Hit;
}

export type Perspective = 'all' | 'active' | number;
interface Band { start: number; end: number; seat: number; day: number }

/** A specific player's timeline can mention their own attacks and completed
 * captures. Outcome metadata can include unseen casualties, even for an attack
 * they made themselves. The rotating perspective shows turn boundaries only. */
export function timelineData(events: BattleEvent[], perspective: Perspective) {
  const turns: Band[] = [];
  const moments: Moment[] = [];
  events.forEach(({ action, actor, day, seat, hits, captured }, index) => {
    const turn = turns.at(-1);
    if (!turn || turn.seat !== seat || turn.day !== day) turns.push({ start: index, end: index + 1, seat, day });
    else turn.end++;
    if (perspective !== 'all' && perspective !== seat) return;
    const attack = (action.kind === 'unit' && ['ACTION_FIRE', 'ACTION_MISSILE'].includes(action.actionId))
      || (action.kind === 'building' && action.actionId === 'ACTION_CANNON_FIRE');
    const hit = perspective === 'all' ? hits?.find(h => h.seat !== seat) ?? hits?.[0] : undefined;
    if (captured || attack || hit) moments.push({ order: index + 1, day, seat, actor, captured, hit });
  });
  return { turns, moments, length: events.length };
}

export interface Marker { first: number; last: number; position: number }

/** Reserve a hit target per marker. Dense spans cycle through their orders and
 * the complete, individually addressable list stays available alongside. */
export function groupMarkers(moments: Moment[], length: number, width: number): Marker[] {
  const grouped: Marker[] = [];
  const gap = width < 720 ? 34 : 28;
  if (!length || width <= 0) return grouped;
  moments.forEach(({ order }, i) => {
    const position = order / length;
    const prev = grouped.at(-1);
    if (prev && (position - prev.position) * width < gap) prev.last = i;
    else grouped.push({ first: i, last: i, position });
  });
  return grouped;
}

/** Only a direct attack gives an unambiguous location for each recorded loss.
 * Area attacks may have hit multiple tiles that the history doesn't identify. */
export function pausedLabels(event: BattleEvent | undefined, perspective: Perspective): BoardLabel[] {
  if (!event || perspective !== 'all') return [];
  const { action, hits, seat } = event;
  if (action.kind !== 'unit' || action.actionId !== 'ACTION_FIRE' || !action.target || !hits) return [];
  const labels: BoardLabel[] = [];
  for (const hit of hits) {
    const tile = hit.seat === seat ? action.to : action.target;
    labels.push({ ...tile, text: '−' + hit.hp + ' HP', color: '#ff9988' });
  }
  return labels;
}
