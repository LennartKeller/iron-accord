import { expect, it } from 'vitest';
import { bootstrap } from '../src/game/bootstrap.node.ts';
import { Game } from '../src/game/game.ts';
import { GameEnums } from '../src/host/enums.ts';
import type { Strike } from '../src/game/save.ts';
import { incomingFire } from '../src/ui/incoming-fire.ts';
import { replayOrder } from '../src/ui/replay-orders.ts';
import { type BattleEvent } from '../src/game/history.ts';

const { createMap, registry, animations } = bootstrap();

function fixture() {
  const map = createMap(16, 5);
  const attacker = map.addPlayer('OS'), human = map.addPlayer('BM');
  human.team = 1;
  map.getGameRules().setFogMode(GameEnums.Fog_OfShroud);
  const artillery = map.addUnit('ROCKETTHROWER', attacker, 2, 2);
  const target = map.addUnit('INFANTRY', human, 7, 2);
  const game = new Game(map, registry, animations);
  const inbox: Strike[][] = [[], []];
  const event: BattleEvent = {
    day: 1, seat: 0, rng: 123, actor: artillery.getUnitID(),
    action: { kind: 'unit', actionId: 'ACTION_FIRE', uid: artillery.uid, to: { x: 2, y: 2 }, target: { x: 7, y: 2 } },
    hits: [{ seat: 1, type: 'INFANTRY', hp: 5, losses: 0, value: 500 }],
  };
  return { map, game, human, artillery, target, inbox, event };
}

it('keeps hidden attackers anonymous in reports, replay captions and camera targets', () => {
  const { game, human, artillery, target, inbox, event } = fixture();
  expect(artillery.isStealthed(human)).toBe(true);
  const finish = incomingFire(game, artillery, { x: 2, y: 2 }, seat => seat === 1, id => id);
  target.setHp(5);
  finish(inbox);
  expect(inbox).toEqual([[], [
    { x: 7, y: 2, source: 'Hidden attacker', target: 'INFANTRY', destroyed: false, loss: 5 },
  ]]);
  expect(replayOrder(game, event, human)).toEqual({ text: 'Hidden order', point: undefined });
  expect(replayOrder(game, event, null).text).toContain('Infantry −5 HP');
  expect(replayOrder(game, event, game.currentPlayer).text).not.toContain('Infantry');
});

it('collects each damaged human unit even when a volley removes it before the UI updates', () => {
  const { map, game, human, artillery, target, inbox, event } = fixture();
  const second = map.addUnit('LIGHT_TANK', human, 7, 3);
  map.addUnit('INFANTRY', human, 3, 2);
  map.vision.update();
  expect(artillery.isStealthed(human)).toBe(false);
  const finish = incomingFire(game, artillery, { x: 2, y: 2 }, seat => seat === 1, id => id);
  target.setHp(0);
  second.setHp(7.5);
  game.cleanupDead();
  finish(inbox);
  expect(inbox[1]).toMatchObject([
    { target: 'INFANTRY', destroyed: true, loss: 10, source: 'ROCKETTHROWER from PLAINS' },
    { target: 'LIGHT_TANK', destroyed: false, loss: 2.5, source: 'ROCKETTHROWER from PLAINS' },
  ]);
  expect(replayOrder(game, event, human).point).toEqual({ x: 7, y: 2 });
});
