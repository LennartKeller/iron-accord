import { describe, expect, it } from 'vitest';
import type { BattleEvent } from '../src/game/history.ts';
import { groupMarkers, pausedLabels, timelineData } from '../src/ui/replay-timeline.ts';
import { address } from '../src/ui/visuals.ts';

const from = { x: 25, y: 1 }, target = { x: 26, y: 1 };
const attack: BattleEvent = {
  day: 2, seat: 0, actor: 'LIGHT_TANK', rng: 50,
  action: { kind: 'unit', uid: 3, actionId: 'ACTION_FIRE', to: from, target },
  hits: [
    { type: 'LIGHT_TANK', seat: 0, hp: 1.2, value: 800, losses: 0 },
    { type: 'ANTI_AIR', seat: 1, hp: 5.3, value: 4000, losses: 0 },
  ],
};
const end: BattleEvent = { day: 2, seat: 0, action: { kind: 'endTurn' }, rng: 0 };
const capture: BattleEvent = {
  day: 2, seat: 1, actor: 'INFANTRY', rng: 0, captured: 'TOWN',
  action: { kind: 'unit', uid: 2, actionId: 'ACTION_CAPTURE', to: { x: 1, y: 2 } },
};
const missile: BattleEvent = {
  ...attack, day: 3, actor: 'INFANTRY', action: { kind: 'unit', uid: 3, actionId: 'ACTION_MISSILE', to: from, steps: [target] },
};
const events = [attack, end, capture, { ...end, seat: 1 }, missile];

describe('battlefield coordinates and replay timeline', () => {
  it('uses the same one-based tile labels beyond the alphabet', () => {
    expect(address(from)).toBe('Z2');
    expect(address(target)).toBe('AA2');
    expect(address({ x: 52, y: 0 })).toBe('BA1');
  });

  it('places an order at its resolved position and uses the defender for hit markers', () => {
    const { moments, turns } = timelineData(events, 'all');
    expect(turns).toEqual([
      { day: 2, seat: 0, start: 0, end: 2 },
      { day: 2, seat: 1, start: 2, end: 4 },
      { day: 3, seat: 0, start: 4, end: 5 },
    ]);
    expect(moments.map(m => m.order)).toEqual([1, 3, 5]);
    expect(moments[0].hit?.type).toBe('ANTI_AIR');
    expect(moments[1].captured).toBe('TOWN');
    expect(pausedLabels(attack, 'all')).toMatchObject([
      { ...from, text: '−1.2 HP' }, { ...target, text: '−5.3 HP' },
    ]);
    expect(pausedLabels(missile, 'all')).toEqual([]);
  });

  it('withholds hidden outcomes, splash casualties and opponent events on a seat view', () => {
    const own = timelineData(events, 0).moments;
    expect(own.map(m => m.order)).toEqual([1, 5]);
    expect(own.every(m => !m.hit)).toBe(true);
    expect(JSON.stringify(own)).not.toContain('ANTI_AIR');
    expect(timelineData(events, 1).moments.map(m => m.order)).toEqual([3]);
    expect(timelineData(events, 'active').moments).toEqual([]);
    expect(pausedLabels(attack, 0)).toEqual([]);
    expect(pausedLabels(attack, 'active')).toEqual([]);
  });

  it('keeps dense recordings navigable with bounded, ordered marker groups', () => {
    const { moments, length } = timelineData(Array(50000).fill(attack), 'all');
    const groups = groupMarkers(moments, length, 320);
    expect(groups.length).toBeLessThanOrEqual(10);
    expect(groups[0].first).toBe(0);
    expect(groups.at(-1)?.last).toBe(length - 1);
    for (let i = 1; i < groups.length; i++) {
      expect(groups[i].first).toBe(groups[i - 1].last + 1);
      expect((groups[i].position - groups[i - 1].position) * 320).toBeGreaterThanOrEqual(34);
    }
    expect(groupMarkers([], 0, 360)).toEqual([]);
    expect(groupMarkers(moments, length, 0)).toEqual([]);
  });
});
