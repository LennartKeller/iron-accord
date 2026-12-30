/**
 * The ported Commander Wars NormalAi, against everything else we have.
 *
 *   npx vite-node tools/bench-normalai.ts
 *   NODES=400 MODEL=models/value.onnx npx vite-node tools/bench-normalai.ts
 *   ONLY=net (the net series alone) or ONLY=coordinated, after the mirrors
 *   MAPS=standard ONLY=coordinated SEED=1 node tools/bench-normalai.ts
 *
 * The point of the port was an opponent authored outside this project, so that
 * "0.867 against greedy" finally has an external referent. Structure follows
 * bench-valuenet.ts deliberately -- same held-out maps, both seats, both fog
 * modes, and the mirror check first -- so the numbers sit beside the ones
 * already in the handoff doc rather than needing their own caveats.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readMap } from '../src/maps/mapreader.ts';
import { loadIntoGameMap } from '../src/maps/loadmap.ts';
import { bootstrap } from '../src/game/bootstrap.node.ts';
import { cwRoot } from '../src/cw/resources.node.ts';
import { Game } from '../src/game/game.ts';
import { GameEnvironment, HeuristicAgent, PlannerAgent, HeuristicEvaluator, playMatch } from '../src/ai/index.ts';
import { DEFAULT_PLANNER_OPTIONS } from '../src/ai/planner.ts';
import { BudgetedValueNet, ValueNetPolicy } from '../src/ai/onnx-evaluator.ts';
import { loadValueNet } from '../src/ai/valuenet.node.ts';
import { NormalAi } from '../src/ai/cw/normalai.ts';
import { CoordinatedAi } from '../src/ai/coordinated.ts';
import { GameEnums } from '../src/host/index.ts';
import { TRAIN_MAPS, VALIDATION_MAPS } from './tune-ai.ts';
import type { Agent } from '../src/ai/agent.ts';

const { registry, animations, rng } = bootstrap();
const matchSeed = Number(process.env.SEED ?? 1);
if (!Number.isSafeInteger(matchSeed)) throw Error('SEED must be an integer');
const nodeBudget = Number(process.env.NODES ?? 400);
const budget = Number(process.env.BUDGET_MS ?? 250);
const maxPerLayer = Number(process.env.MAX_PER_LAYER ?? 36);
const replyActions = Number(process.env.REPLY ?? DEFAULT_PLANNER_OPTIONS.opponentReplyActions);
const modelPath = process.env.MODEL ?? 'models/value.onnx';

const evaluator = fs.existsSync(modelPath) ? await loadValueNet(modelPath) : null;
const budgeted = evaluator
  ? new BudgetedValueNet(evaluator, new HeuristicEvaluator(), maxPerLayer) : null;

/**
 * The policy head, when the model was trained with one.
 *
 * Without it the net can only re-rank a shortlist the hand-priced scorer chose,
 * so a move that scorer misprices is never searched at all. With it the net
 * decides what to search as well as how to score it -- which is the whole point
 * of cloning an AI's actions rather than only its outcomes.
 */
const policy = (() => {
  if (!evaluator) return null;
  const metaPath = modelPath.replace(/\.onnx$/, '') + '.json';
  if (!fs.existsSync(metaPath)) return null;
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  if (!meta.actions || !meta.actionNames?.length) return null;
  return new ValueNetPolicy(evaluator, meta.actionNames);
})();

type Side = 'normalai' | 'coordinated' | 'greedy' | 'plain' | 'net' | 'policy';

function agentFor(side: Side, seed: number): Agent {
  switch (side) {
    case 'normalai': return new NormalAi({ seed });
    case 'coordinated': return new CoordinatedAi({ seed });
    case 'greedy': return new HeuristicAgent();
    case 'plain':
      return new PlannerAgent({
        timeBudgetMs: budget, nodeBudget, opponentReplyActions: replyActions,
      });
    case 'net':
      return new PlannerAgent({
        timeBudgetMs: budget, nodeBudget, opponentReplyActions: replyActions,
        evaluator: budgeted ?? undefined,
      });
    case 'policy':
      return new PlannerAgent({
        timeBudgetMs: budget, nodeBudget, opponentReplyActions: replyActions,
        evaluator: budgeted ?? undefined,
        policy: policy ?? undefined,
      });
  }
}

async function duel(file: string, seed: number, fog: number, left: Side, right: Side, leftSeat: number) {
  const map = loadIntoGameMap(readMap(fs.readFileSync(path.join(cwRoot(), file))), registry);
  map.getGameRules().setFogMode(fog);
  const game = new Game(map, registry, animations);
  map.vision.update();
  const env = new GameEnvironment(map, registry, { maxDays: 60, maxFieldChoices: 6, rng, seed }, game);
  // The script RNG is process-wide; without a reset the previous match's combat
  // luck carries into this one.
  env.reset(seed);
  const agents = leftSeat === 0
    ? [agentFor(left, seed), agentFor(right, seed)]
    : [agentFor(right, seed), agentFor(left, seed)];
  const started = Date.now();
  const result = await playMatch(env, agents, { maxSteps: 6000 });
  return { ...result, ms: Date.now() - started };
}

async function series(label: string, left: Side, right: Side, maps: string[], fogs: number[]) {
  const tally = new Map<number, { wins: number; losses: number; draws: number; ms: number }>();
  for (const fog of fogs) tally.set(fog, { wins: 0, losses: 0, draws: 0, ms: 0 });
  let stepLimited = 0;
  let steps = 0;

  for (const file of maps) {
    for (const fog of fogs) {
      for (const seat of [0, 1]) {
        const r = await duel(file, matchSeed, fog, left, right, seat);
        steps += r.steps;
        const t = tally.get(fog)!;
        t.ms += r.ms;
        if (r.reason === 'step-limit') stepLimited++;
        if (r.winner === null || r.winner < 0) t.draws++;
        else if (r.winner === seat) t.wins++;
        else t.losses++;
      }
    }
  }

  let wins = 0, losses = 0, draws = 0, ms = 0;
  for (const t of tally.values()) { wins += t.wins; losses += t.losses; draws += t.draws; ms += t.ms; }
  const played = wins + losses + draws;
  const rate = (wins + draws / 2) / played;
  const split = fogs.map(fog => {
    const t = tally.get(fog)!;
    const n = t.wins + t.losses + t.draws;
    return `${fog === GameEnums.Fog_Off ? 'off' : 'war'} ${((t.wins + t.draws / 2) / n).toFixed(3)}`;
  }).join('  ');
  console.log(`${label.padEnd(30)} ${wins}W ${losses}L ${draws}D  rate ${rate.toFixed(3)}  ` +
    `[fog ${split}]  n=${played}  ${steps} orders  ${(ms / played / 1000).toFixed(1)}s/match` +
    (stepLimited > 0 ? `  STEP-LIMITED ${stepLimited}` : ''));
  return rate;
}

/**
 * Defaults to the same held-out list the value-net numbers in the handoff doc
 * were measured on, so this sits directly beside "net v greedy" rather than
 * needing its own caveats. VALIDATION_MAPS is only six boards -- 24 matches,
 * standard error near 0.1 -- which cannot separate anything.
 */
const mapsFile = process.env.MAPS_FILE ?? 'data/heldout-maps.json';
function benchmarkMaps(): string[] {
  if (process.env.MAPS === 'standard') {
    return fs.readdirSync(path.join(cwRoot(), 'maps', '2_player'))
      .filter(file => file.endsWith('.map')).sort().map(file => 'maps/2_player/' + file);
  }
  if (process.env.MAPS === 'all') return [...TRAIN_MAPS, ...VALIDATION_MAPS];
  return fs.existsSync(mapsFile) ? JSON.parse(fs.readFileSync(mapsFile, 'utf8')) as string[] : VALIDATION_MAPS;
}
const maps = benchmarkMaps();
const fogs = [GameEnums.Fog_Off, GameEnums.Fog_OfWar];

console.log(`model ${evaluator ? modelPath : '(none found -- net series skipped)'}`);
console.log(`${nodeBudget} nodes/turn, maxPerLayer ${maxPerLayer}, reply ${replyActions}, ` +
  `${maps.length} maps, both fog modes, seed ${matchSeed}\n`);

// If a mirror duel is not exactly 0.500 the harness is biased and nothing below
// it means anything.
const mirror = await series('mirror (greedy v greedy)', 'greedy', 'greedy', maps, fogs);
if (Math.abs(mirror - 0.5) > 1e-9) {
  console.log(`\nHARNESS BIASED: mirror returned ${mirror.toFixed(3)}, expected 0.500. Stop.`);
  process.exit(1);
}
// NormalAi against itself must also be 0.500, or the port carries a seat bias
// and every number below it is measuring that instead.
const selfMirror = await series('mirror (normalai v normalai)', 'normalai', 'normalai', maps, fogs);
if (Math.abs(selfMirror - 0.5) > 1e-9) {
  console.log(`\nPORT SEAT-BIASED: normalai mirror returned ${selfMirror.toFixed(3)}. Stop.`);
  process.exit(1);
}
console.log('');

const only = process.env.ONLY ?? '';
if (!only) {
  await series('normalai v greedy', 'normalai', 'greedy', maps, fogs);
  await series('normalai v plain planner', 'normalai', 'plain', maps, fogs);
}
if (!only || only === 'coordinated') {
  await series('coordinated v normalai', 'coordinated', 'normalai', maps, fogs);
}
if (budgeted && only !== 'coordinated') await series('normalai v net planner', 'normalai', 'net', maps, fogs);
// ONLY=net stops here: the policy series cost more than everything else
// combined and policy guidance is already measured as harmful.
if (policy && !only) {
  // The teacher against its student: a net cloning NormalAi's actions should
  // land below it, and by how much is the number this dataset was built for.
  await series('normalai v policy planner', 'normalai', 'policy', maps, fogs);
  await series('policy planner v greedy', 'policy', 'greedy', maps, fogs);
}
