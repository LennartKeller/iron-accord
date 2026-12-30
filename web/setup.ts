import { sceneConfig, sanitizeConfig, LIMITS, type GameConfig, type SeatConfig, type SeatController } from '../src/game/config.ts';
import { gameMapFromScene } from '../src/game/fromscene.ts';
import { describeVictoryRules, type VictoryRuleInfo } from '../src/game/victory.ts';
import type { Scene } from '../src/maps/scene.ts';
import { QUICK_MAP_ID } from '../src/maps/catalogue.ts';
import type { ScriptRegistry } from '../src/scripts/types.ts';

const $ = <T extends HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const AGENTS = ['coordinated', 'commanderwars', 'heuristic', 'planner', 'valuenet'];
const setup = $<HTMLDialogElement>('#setup');
type Start = (scene: Scene, draft: GameConfig) => void;
let pending: Scene | null = null;
let onStart: Start;

const PREFS = 'iron-accord.setup.v1';
type Preferences = Partial<Pick<GameConfig, 'fog' | 'unitLimit' | 'fundsModifier' | 'passDevice'>> & {
  opponent?: string;
  seats?: Pick<SeatConfig, 'controller' | 'agent'>[];
};
const agentName = (name?: string) => name && AGENTS.includes(name) && name !== 'valuenet' ? name : 'coordinated';
function preferences(): Preferences {
  try {
    const prefs = JSON.parse(localStorage.getItem(PREFS) ?? 'null');
    if (prefs && Array.isArray(prefs.seats) && ['war', 'off', 'shroud'].includes(prefs.fog)) return prefs;
  } catch { /* Optional. */ }
  return {};
}
export function rememberSetup(config: GameConfig): void {
  const opponent = config.seats.find(s => s.controller === 'ai')?.agent ?? preferences().opponent;
  const { fog, unitLimit, fundsModifier, passDevice, seats } = config;
  const controllers = seats.map(({ controller, agent }) => ({ controller, agent }));
  try { localStorage.setItem(PREFS, JSON.stringify({ fog, unitLimit, fundsModifier, passDevice, seats: controllers, opponent })); }
  catch { /* Optional. */ }
}

/** Short, symmetric pre-deployed match. P1 always gets the opening move. */
export function quickConfig(scene: Scene): GameConfig {
  const prefs = preferences();
  const draft = sceneConfig(scene);
  draft.fog = prefs.fog ?? 'off';
  draft.seats[1].controller = 'ai';
  draft.seats[1].agent = agentName(prefs.opponent);
  return draft;
}

export function showSetup(
  scene: Scene, registry: ScriptRegistry | null, current: GameConfig | null, linked: boolean, start: Start,
  quick = false,
): void {
  $('#setupTitle').textContent = scene.name;
  $('#setupNote').textContent =
    `${scene.width}×${scene.height} · ${scene.players.length} players`
    + (scene.author ? ` · by ${scene.author}` : '');

  const draft = quick ? quickConfig(scene) : sceneConfig(scene);
  const prefs = preferences();
  draft.passDevice = prefs.passDevice ?? true;
  draft.fog = prefs.fog ?? current?.fog ?? 'off';
  if (!quick) {
    draft.unitLimit = current?.unitLimit ?? prefs.unitLimit ?? 0;
    draft.fundsModifier = current?.fundsModifier ?? prefs.fundsModifier ?? 1;
  }
  if (current?.startingFunds && !current.mapFunds && !draft.mapFunds) draft.startingFunds = current.startingFunds;
  if (current && !linked && current.seats.length === draft.seats.length) {
    draft.victoryRules = { ...current.victoryRules };
  }
  if (!quick) draft.seats.forEach((seat, i) => {
    const saved = prefs.seats?.length === draft.seats.length ? prefs.seats[i] : undefined;
    seat.controller = saved?.controller === 'ai' ? 'ai' : 'human';
    seat.agent = agentName(saved?.agent ?? prefs.opponent);
  });
  $('#quickPreset').hidden = scene.id === QUICK_MAP_ID;
  $('#setupWarning').textContent = linked
    ? 'Your saved match is still active. Start replaces the autosave. Cancel returns to your match.'
    : 'Start replaces the autosave. Named saves are kept.';
  $('#teamModes').hidden = new Set(draft.seats.map(s => s.team)).size === draft.seats.length;
  $('#mapFundsLabel').hidden = !draft.mapFunds;
  $<HTMLInputElement>('#cfgMapFunds').checked = draft.mapFunds === true;
  $('#mapFundsNote').textContent = scene.players.map((p, i) => `P${i + 1} · ${p.funds} G`).join(' / ');
  ($('#cfgFog') as HTMLSelectElement).value = draft.fog;
  ($('#cfgFunds') as HTMLInputElement).value = String(draft.startingFunds);
  ($('#cfgUnitLimit') as HTMLInputElement).value = String(draft.unitLimit);
  ($('#cfgIncome') as HTMLSelectElement).value = String(draft.fundsModifier);
  updateRuleHints();
  $<HTMLInputElement>('#cfgPass').checked = draft.passDevice ?? true;
  renderSeats(draft, scene);
  renderVictoryRules(draft, scene, registry);
  setupDraft = draft;
  pending = scene;
  onStart = start;
  if (!setup.open) setup.showModal();
  $('.setup').scrollTop = 0;
}

let setupDraft: GameConfig | null = null;
let victoryRuleInfos: VictoryRuleInfo[] = [];

/**
 * Builds the victory-condition controls from the rule scripts themselves —
 * names, help text, input kinds, defaults and maxima all come from
 * gamerules/victory/*.js, so nothing here has to know what a rule does.
 */
function renderVictoryRules(draft: GameConfig, scene: Scene, registry: ScriptRegistry | null): void {
  const host = $('#victoryRules');
  host.replaceChildren();
  if (!registry) return;

  // The rules read the board to work out their defaults — the capture target
  // scales with the number of properties — so they need a real map.
  victoryRuleInfos = describeVictoryRules(gameMapFromScene(scene, registry, draft), registry);

  for (const info of victoryRuleInfos) {
    const values = draft.victoryRules[info.ruleID]
      ?? info.items.map(item => item.defaultValue);

    const block = document.createElement('div');
    block.className = 'rule';
    const head = document.createElement('div');
    head.className = 'rule__head';

    const [first] = info.items;
    if (first?.type === 'checkbox') {
      const toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.id = `vr-${info.ruleID}-0`;
      toggle.checked = values[0] !== 0;
      head.append(toggle);
    }
    const title = document.createElement('strong');
    title.textContent = info.name;
    head.append(title);

    if (first?.type === 'spinbox') {
      const input = document.createElement('input');
      input.type = 'number';
      input.id = `vr-${info.ruleID}-0`;
      input.min = '0';
      input.max = String(first.maxValue);
      input.value = String(values[0] ?? first.defaultValue);
      head.append(input);
    }
    block.append(head);

    if (info.description) {
      const note = document.createElement('div');
      note.className = 'rule__desc';
      // Rule text carries the engine's own inline markup (<r>, <div c='#0f0'>),
      // which means nothing to a browser — strip it rather than inject it.
      note.textContent = info.description.replace(/<[^>]*>/g, '');
      block.append(note);
    }

    const extras = info.items.slice(1);
    if (extras.length > 0) {
      const row = document.createElement('div');
      row.className = 'rule__items';
      extras.forEach((item, offset) => {
        const index = offset + 1;
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.id = `vr-${info.ruleID}-${index}`;
        if (item.type === 'checkbox') {
          input.type = 'checkbox';
          input.checked = (values[index] ?? item.defaultValue) !== 0;
        } else {
          input.type = 'number';
          input.min = '0';
          input.max = String(item.maxValue);
          input.value = String(values[index] ?? item.defaultValue);
        }
        // Checkbox reads "[x] Team counter"; a number reads "Unit value [60]".
        if (item.type === 'checkbox') label.append(input, document.createTextNode(` ${item.name}`));
        else label.append(document.createTextNode(`${item.name} `), input);
        row.append(label);
      });
      block.append(row);
    }
    host.append(block);
  }
}

/** Reads the controls back into rule values. */
function readVictoryRules(): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const info of victoryRuleInfos) {
    out[info.ruleID] = info.items.map((item, index) => {
      const input = document.getElementById(`vr-${info.ruleID}-${index}`) as HTMLInputElement | null;
      if (!input) return item.defaultValue;
      if (item.type === 'checkbox') return input.checked ? 1 : 0;
      const value = Math.round(Number(input.value));
      return Number.isFinite(value) ? Math.min(Math.max(value, 0), item.maxValue) : 0;
    });
  }
  return out;
}

/** Reads a numeric field, clamping it into range so the form cannot go negative. */
function readClamped(id: string, bounds: { min: number; max: number }): number {
  const input = $<HTMLInputElement>(id);
  const value = Math.round(Number(input.value));
  const clamped = Number.isFinite(value)
    ? Math.min(Math.max(value, bounds.min), bounds.max)
    : bounds.min;
  // Write it back so the field always shows what will actually be used.
  if (String(clamped) !== input.value) input.value = String(clamped);
  return clamped;
}

/** Spells out what the zero values mean, since both read as "unset" otherwise. */
function updateRuleHints(): void {
  const authored = $<HTMLInputElement>('#cfgMapFunds').checked;
  $<HTMLInputElement>('#cfgFunds').disabled = authored;
  const funds = readClamped('#cfgFunds', LIMITS.startingFunds);
  const limit = readClamped('#cfgUnitLimit', LIMITS.unitLimit);
  $('#cfgFundsHint').textContent = authored ? 'set by the map' : funds === 0 ? 'day-1 income only' : '';
  $('#cfgUnitLimitHint').textContent = limit === 0 ? 'unlimited' : `max ${limit} per player`;
}

const ARMIES = ['OS', 'BM', 'GE', 'YC', 'BH', 'BG', 'MA', 'AC', 'BD', 'DM', 'GS', 'PF', 'TI'];

function renderSeats(draft: GameConfig, scene: Scene): void {
  const updatePass = () => {
    $('#passOption').hidden = draft.seats.length < 2 || draft.seats.some(s => s.controller === 'ai');
  };
  updatePass();
  const body = $<HTMLTableSectionElement>('#seatRows');
  body.replaceChildren(...draft.seats.map((seat, index) => {
    const row = document.createElement('tr');

    const seatCell = document.createElement('td');
    const dot = document.createElement('span');
    dot.className = 'seat-dot';
    dot.style.background = scene.players[index].color;
    seatCell.append(dot, document.createTextNode(`P${index + 1}`));

    const armyCell = document.createElement('td');
    const armies = ARMIES.includes(seat.army) ? ARMIES : [seat.army, ...ARMIES];
    armyCell.append(select(armies, seat.army, value => { seat.army = value; }, { '': 'Map' }));

    const teamCell = document.createElement('td');
    const teams = draft.seats.map((_, i) => String(i + 1));
    teamCell.append(select(teams, String(seat.team + 1), value => { seat.team = Number(value) - 1; }));

    // Controller and opponent share a cell: the opponent picker is meaningless
    // for a human seat, so it appears only when one is needed.
    const controlCell = document.createElement('td');
    // The shipped value net was trained before the damage formula was fixed, so
    // it prices fights by rules the game no longer has. It stays loadable for a
    // saved battle that uses it and is otherwise not offered until retrained.
    const offered = AGENTS.filter(key => key !== 'valuenet' || seat.agent === 'valuenet');
    const opponent = select(offered, seat.agent ?? 'coordinated',
      value => { seat.agent = value; }, {
        heuristic: 'Greedy (fast)', commanderwars: 'Commander Wars', coordinated: 'Coordinated (experimental)',
        planner: 'Planner', valuenet: 'Planner + value net (outdated model)',
      });
    opponent.hidden = seat.controller !== 'ai';
    controlCell.append(select(['human', 'ai'], seat.controller, value => {
      seat.controller = value as SeatController;
      updatePass();
      opponent.hidden = seat.controller !== 'ai';
    }, { human: 'Human', ai: 'Computer' }), opponent);

    row.append(seatCell, armyCell, teamCell, controlCell);
    const labels = ['Army', 'Team', 'Controller', 'Opponent'];
    row.querySelectorAll('select').forEach((input, i) => input.setAttribute('aria-label', `Player ${index + 1} ${labels[i]}`));
    return row;
  }));
}

function select(values: string[], current: string, onChange: (value: string) => void,
  labels: Record<string, string> = {}): HTMLSelectElement {
  const element = document.createElement('select');
  element.replaceChildren(...values.map(value => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = labels[value] ?? value;
    if (value === current) option.selected = true;
    return option;
  }));
  element.addEventListener('change', () => onChange(element.value));
  return element;
}

$('#setupCancel').addEventListener('click', () => setup.close());
for (const id of ['#cfgFunds', '#cfgUnitLimit']) {
  $<HTMLInputElement>(id).addEventListener('input', updateRuleHints);
  $<HTMLInputElement>(id).addEventListener('blur', updateRuleHints);
}
$('#setupStart').addEventListener('click', () => {
  if (!setupDraft || !pending) return;
  setupDraft.passDevice = $<HTMLInputElement>('#cfgPass').checked;
  setupDraft.mapFunds = $<HTMLInputElement>('#cfgMapFunds').checked;
  setupDraft.fog = ($('#cfgFog') as HTMLSelectElement).value as GameConfig['fog'];
  setupDraft.startingFunds = readClamped('#cfgFunds', LIMITS.startingFunds);
  setupDraft.unitLimit = readClamped('#cfgUnitLimit', LIMITS.unitLimit);
  setupDraft.fundsModifier = Number(($('#cfgIncome') as HTMLSelectElement).value) || 1;
  setupDraft.victoryRules = readVictoryRules();
  const config = sanitizeConfig(setupDraft);
  onStart(pending, config);
});

$('#cfgMapFunds').addEventListener('change', updateRuleHints);
for (const choice of ['mapTeams', 'freeForAll', 'vsComputer', 'allHuman']) {
  $('#' + choice).addEventListener('click', () => {
    if (!pending || !setupDraft) return;
    const defaults = sceneConfig(pending);
    setupDraft.seats.forEach((seat, i) => {
      if (choice === 'mapTeams') seat.team = defaults.seats[i].team;
      if (choice === 'freeForAll') seat.team = i;
      if (choice === 'vsComputer') seat.controller = i === 0 ? 'human' : 'ai';
      if (choice === 'allHuman') seat.controller = 'human';
    });
    if (choice === 'allHuman') $<HTMLInputElement>('#cfgPass').checked = true;
    renderSeats(setupDraft, pending);
  });
}
