import { describe, expect, it } from 'vitest';
import { bootstrap } from '../src/game/bootstrap.node.ts';
import { Game } from '../src/game/game.ts';
import { GameEnvironment } from '../src/ai/environment.ts';
import { HeuristicAgent } from '../src/ai/heuristic.ts';
import { BuildingHost } from '../src/host/building.ts';
import { actionKey } from '../src/ai/actions.ts';
import { selectOrder } from '../src/ai/agent.ts';
import { GameEnums } from '../src/host/enums.ts';
import { snapshot } from '../src/game/snapshot.ts';
import { buildThreatMap, captureTargets } from '../src/ai/evaluate.ts';

const { registry, animations, rng, createMap } = bootstrap();

function fixture(x: number, shroud = false, clear = false) {
  const map = createMap(21, 3, 'PLAINS');
  const self = map.addPlayer('os'), enemy = map.addPlayer('bm');
  enemy.team = 1;
  map.getGameRules().setFogMode(clear ? GameEnums.Fog_Off :
    shroud ? GameEnums.Fog_OfShroud : GameEnums.Fog_OfWar);
  map.addUnit('INFANTRY', self, 10, 1);
  map.addUnit('LIGHT_TANK', enemy, shroud ? 20 : x, 1);
  if (shroud) {
    const hq = new BuildingHost(map, 'HQ', enemy);
    hq.setTerrain(map.getTerrain(x, 1));
    map.getTerrain(x, 1).building = hq;
    hq.init();
  }
  const game = new Game(map, registry, animations);
  const env = new GameEnvironment(map, registry, { rng }, game);
  const agent = new HeuristicAgent();
  agent.beginTurn(env);
  const actions = env.legalActions();
  const observation = env.observe();
  const threat = buildThreatMap(game, self);
  return {
    observation: [...observation.planes, ...observation.scalars],
    choices: actions.map(actionKey), choice: agent.selectAction(env, actions),
    threat: Array.from({ length: map.width }, (_, i) => threat.at(i, 1)), objectives: captureTargets(game, self),
  };
}

describe('Greedy plays the visible position', () => {
  it('plans on apparently empty factories and retries elsewhere without disturbing the hidden unit', async () => {
    const map = createMap(11, 5, 'PLAINS');
    const self = map.addPlayer('os'), enemy = map.addPlayer('bm');
    enemy.team = 1;
    for (const x of [1, 9]) {
      const b = new BuildingHost(map, 'FACTORY', self);
      b.setTerrain(map.getTerrain(x, 2)); map.getTerrain(x, 2).building = b; b.init();
    }
    const game = new Game(map, registry, animations);
    const env = new GameEnvironment(map, registry, { rng }, game);
    self.funds = 12000;
    const agent = new HeuristicAgent();
    agent.beginTurn(env);
    const original = env.legalActions();
    const preferred = agent.selectAction(env, original);
    if (preferred?.kind !== 'build') throw Error('Expected production');
    const hidden = map.addUnit('INFANTRY', enemy, preferred.at.x, preferred.at.y);
    hidden.setHidden(true);
    const before = snapshot(game);
    expect(env.legalActions()).not.toContainEqual(preferred);
    const apparent = env.legalActions({ apparentProduction: true });
    expect(apparent).toEqual(original);
    agent.beginTurn(env);
    expect(agent.selectAction(env, apparent)).toEqual(preferred);
    const chosen = await selectOrder(agent, env);
    expect(chosen).toMatchObject({ kind: 'build', at: { x: 10 - preferred.at.x, y: 2 } });
    expect(snapshot(game)).toEqual(before);
    expect(map.getUnitAt(preferred.at.x, preferred.at.y)).toBe(hidden);
    expect(env.step(chosen).info.accepted).toBe(true);
  });

  it('ignores a tank outside vision and reacts to a visible one', () => {
    expect(fixture(5)).toEqual(fixture(15));
    expect(fixture(5, false, true).threat).not.toEqual(fixture(15, false, true).threat);
  });
  it('scouts without knowing which side has the undiscovered HQ', () => {
    expect(fixture(1, true)).toEqual(fixture(19, true));
    expect(fixture(1, true, true).objectives).toMatchObject([{ x: 1 }]);
  });
});
