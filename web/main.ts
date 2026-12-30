import { recordOrder, startHistory, type BattleHistory } from '../src/game/history.ts';
import type { ActionDescriptor } from '../src/ai/actions.ts';
import { buildingArea, buildingOrders, deploymentTile, orderName, type BuildingOrder, type Point } from '../src/ui/building-orders.ts';
import { incomingFire } from '../src/ui/incoming-fire.ts';
import { readyBases, focusTurn, centreOn } from '../src/ui/turn-focus.ts';
import { apparentCanProduceAt } from '../src/ai/cw/visibility.ts';
import { playback } from './playback.ts';
import { library } from './library.ts';
import { replayViewer } from './replay.ts';
import { showResults } from './results.ts';
import { quickConfig, rememberSetup, showSetup } from './setup.ts';
import { DEFAULT_MAP_ID, QUICK_MAP_ID, STARTER_MAPS, type MapEntry as IndexEntry } from '../src/maps/catalogue.ts';
import { mapBrowser } from './maps.ts';
import { displayName as scriptName } from '../src/ui/display-name.ts';
import { TacticalPanel } from '../src/ui/tactical-panel.ts';
import { captureSave, readSave, writeSave, requireSaveScripts, restoreSave, SAVE_KEY, type SavedGame, type Strike } from '../src/game/save.ts';
import { animateFeedback, captureFeedback } from '../src/ui/action-feedback.ts';
import { SpriteStore } from '../src/render/sprites.ts';
import { SceneRenderer } from '../src/render/renderer.ts';
import { PointerControls } from '../src/input/pointer.ts';
import { unitVisibleToViewer } from '../src/render/visibility.ts';
import { boardView } from '../src/render/board.ts';
import { terrainAt, type Scene } from '../src/maps/scene.ts';
import { drawOverview, drawOverviewMarks, overviewCell } from '../src/ui/minimap.ts';
import { SoundPlayer } from '../src/ui/sound.ts';
import { soundBus } from '../src/host/sound.ts';
import { snapshot, restore, type GameState } from '../src/game/snapshot.ts';
import { actionableTiles } from '../src/game/pathfinding.ts';
import { assetFileName } from '../src/cw/assetname.ts';
import { bootstrapBrowser } from '../src/game/bootstrap.browser.ts';
import { gameMapFromScene } from '../src/game/fromscene.ts';
import { Game, fogViewerIndex, nextObserverSeat, type ActionStep } from '../src/game/game.ts';

import { threatenedTiles } from '../src/game/threat.ts';
import {
  GameEnvironment, HeuristicAgent, NormalAi, PlannerAgent, applyAction,
  type Agent,
} from '../src/ai/index.ts';
import { ValueNetAgent } from '../src/ai/valuenet.web.ts';
import { CoordinatedAi } from '../src/ai/coordinated.ts';
import { selectOrder } from '../src/ai/agent.ts';
import { sceneConfig, type GameConfig } from '../src/game/config.ts';
import { GameEnums, type Unit, type AnimationRunner, type Mulberry32, type Player } from '../src/host/index.ts';
import type { ScriptRegistry } from '../src/scripts/types.ts';

const $ = <T extends HTMLElement>(selector: string): T =>
  document.querySelector<T>(selector)!;

const canvas = $<HTMLCanvasElement>('#stage');
const titleEl = $('#title');
const statusEl = $('#status');
const turnEl = $('#turn');
const menuEl = $('#menu');
const bannerEl = $('#banner');
const endTurnButton = $<HTMLButtonElement>('#endturn');
const nextUnitButton = $<HTMLButtonElement>('#nextunit');
const observerButton = $<HTMLButtonElement>('#observer');
const picker = $<HTMLDialogElement>('#picker');
const settingsDialog = $<HTMLDialogElement>('#settingsDialog');
const setup = $<HTMLDialogElement>('#setup');

/**
 * Everything is fetched relative to the deployment root. GitHub Pages serves a
 * project site from a subpath, so absolute "/sprites/..." URLs would 404 there
 * while working perfectly in local development.
 */
const BASE = import.meta.env.BASE_URL;
const asset = (relativePath: string) => `${BASE}${relativePath}`.replace(/([^:])\/{2,}/g, '$1/');

const sprites = new SpriteStore(
  id => asset(`sprites/${assetFileName(id)}.png`),
  name => asset(`colortables/${assetFileName(name)}.png`),
);
const renderer = new SceneRenderer(canvas, sprites);
const speed = playback(renderer, requestRender);
const tacticalPanel = new TacticalPanel($('#tactical-panel'), sprites);
tacticalPanel.colorTableForPlayer = index => scene?.players[index]?.colorTable;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
renderer.reducedMotion = reducedMotion.matches;
reducedMotion.addEventListener('change', event => {
  renderer.reducedMotion = event.matches;
  renderer.clearAnimations();
  requestRender();
});
// Repaint once a sprite we needed mid-frame has decoded.
renderer.onSpriteReady = () => requestRender();

let registry: ScriptRegistry | null = null;
let animations: AnimationRunner | null = null;
/** The script RNG the whole battle draws luck from; set alongside `registry`. */
let rng: Mulberry32 | null = null;
let game: Game | null = null;
let scene: Scene | null = null;
let env: GameEnvironment | null = null;
let battleLog: BattleHistory | null = null;
let unitPlan: Extract<ActionDescriptor, { kind: 'unit' }> | null = null;
/** Independent opponent choices; experimental coordination leaves NormalAi unchanged. */
const AGENTS: Record<string, () => Agent> = {
  heuristic: () => new HeuristicAgent(),
  commanderwars: () => new NormalAi({
    name: 'commanderwars',
    // Break ties with a fresh seed for each battle.
    seed: (Math.random() * 0x7fffffff) >>> 0 || 1,
  }),
  coordinated: () => new CoordinatedAi({ seed: (Math.random() * 0x7fffffff) >>> 0 || 1 }),
  // A visible turn should not stall on a phone, so the search is kept short.
  planner: () => new PlannerAgent({ timeBudgetMs: 250 }),
  // Same search, learned position evaluation. The model loads on first use.
  valuenet: () => new ValueNetAgent(250),
};

const agents = new Map<number, { key: string; agent: Agent }>();

/**
 * The agent for a seat, built once and kept so its memory survives the turn.
 *
 * Keyed on the registry name rather than on `agent.name`. Those matched only by
 * convention, and when they did not the seat was rebuilt on every single call:
 * an agent that carries state across a turn then loses it constantly. NormalAi
 * showed it plainly -- its production system opens with six infantry, so a
 * per-call rebuild bought six infantry every turn and never reached the rest of
 * the build distribution.
 */
function agentFor(seat: number): Agent {
  const wanted = config?.seats[seat]?.agent ?? 'heuristic';
  let existing = agents.get(seat);
  if (!existing || existing.key !== wanted) {
    existing = { key: wanted, agent: (Object.hasOwn(AGENTS, wanted) ? AGENTS[wanted] : AGENTS.heuristic)() };
    agents.set(seat, existing);
  }
  return existing.agent;
}
/** Set while the AI is playing, so taps do not fight it for control. */
let aiRunning = false;
let starting = true;
let sceneLoading = true;
let sceneLoadVersion = 0;

// Do not open a stale library snapshot or start a second board while the
// current scene is still loading. Settings stays available throughout.
function setSceneLoading(value: boolean) {
  sceneLoading = value;
  for (const id of ['#pick', '#newgame', '#libraryOpen']) $<HTMLButtonElement>(id).disabled = value;
}

const options = { dimSpent: true };
/** Config for the game currently being set up, then for the running game. */
let config: GameConfig | null = null;
const fogEnabled = () => (config?.fog ?? 'off') !== 'off';

let autosaveAllowed = true;

// Storage can itself throw (for example when cookies/storage are disabled).
function saveStatus(message: string, failed = false): void {
  $('#saveStatus').textContent = message;
  const indicator = $('#saveIndicator');
  indicator.textContent = failed ? 'Unsaved' : 'Saved';
  indicator.dataset.state = failed ? 'error' : 'ok';
  indicator.title = message;
  $('#libraryOpen').title = 'Saves and replays · ' + message;
  indicator.hidden = false;
}

/** Only called at committed order boundaries. The timeline and reports
 * are shared until the autosave is written or the archive is detached. */
function position(): SavedGame | null {
  if (!game || !scene || !config || !rng || sceneLoading) return null;
  const saved = captureSave(game, scene, config, rng, currentMapId);
  saved.reports = reports;
  if (battleLog) saved.history = battleLog;
  if (sharedGame()) saved.passing = pass.open;
  saved.agentStates = Object.fromEntries([...agents].flatMap(([seat, entry]) =>
    entry.agent instanceof NormalAi || entry.agent instanceof CoordinatedAi
      ? [[seat, { key: entry.key, state: entry.agent.saveState() }]] : []));
  return saved;
}

function currentSave(): SavedGame | null {
  return structuredClone(position());
}

function autosave(): void {
  if (!autosaveAllowed) return;
  try {
    const saved = position();
    if (!saved) return;
    if (!writeSave(localStorage, saved)) {
      // An exceptionally long match can exceed localStorage. Keep it playable
      // on reload, and offer the full timeline in IndexedDB or a download.
      delete saved.history;
      if (!writeSave(localStorage, saved)) throw new Error('Storage write failed');
      saveStatus('Position saved. Low storage for replay. Use Saves to keep or export the full match.');
      $('#saveIndicator').textContent = 'Position only';
      $('#saveIndicator').dataset.state = 'limited';
      return;
    }
    saveStatus(`Saved on this device at ${new Date(saved.savedAt).toLocaleTimeString()}. Reload to resume.`);
  } catch {
    saveStatus('Autosave unavailable. Use Saves to keep a copy or export this match.', true);
  }
}

window.addEventListener('storage', event => {
  if (event.key !== SAVE_KEY || event.newValue === null) return;
  autosaveAllowed = false;
  $('#quick').hidden = true;
  saveStatus('Another tab changed the autosave. Use Saves to keep this match separately.', true);
});

/**
 * What the next tap means.
 *
 *   idle          nothing picked up
 *   moving        a unit is selected and its range is shown
 *   choosing      the unit has a destination and the action menu is open
 *   targeting     an attack is being aimed
 */
type Mode = 'idle' | 'moving' | 'choosing' | 'targeting' | 'picking';
let mode: Mode = 'idle';
let actor: Unit | null = null;
let destination: { x: number; y: number } | null = null;

let battleAnchor: { x: number; y: number } | null = null;
function positionBattle(): void {
  if (!battleAnchor || tacticalPanel.element.hidden) return;
  const point = renderer.camera.worldToScreen(battleAnchor.x, battleAnchor.y);
  const canvasRect = canvas.getBoundingClientRect();
  tacticalPanel.positionBattle({ x: point.x + canvasRect.left, y: point.y + canvasRect.top }, {
    left: 8, right: window.innerWidth - 8,
    top: $('.bar--top').getBoundingClientRect().bottom + 8,
    bottom: $('.bar--bottom').getBoundingClientRect().top - 8,
  });
}

let frameQueued = false;
function requestRender(): void {
  if (frameQueued) return;
  frameQueued = true;
  requestAnimationFrame(() => {
    frameQueued = false;
    renderer.camera.clampTo(renderer.worldWidth, renderer.worldHeight);
    positionBattle();
    const wasAnimating = renderer.isAnimating;
    renderer.render();
    drawMinimap();
    if (renderer.isAnimating) requestRender();
    else if (wasAnimating) syncTurn();
  });
}

// --- sound --------------------------------------------------------------------

const SOUND_KEY = 'iron-accord.sound';
const sound = new SoundPlayer(file => asset(`sounds/${file}`));
try { sound.enabled = localStorage.getItem(SOUND_KEY) !== 'off'; } catch { /* storage unavailable */ }
// Audio may only start from a gesture; the first touch or key unlocks it.
for (const type of ['pointerdown', 'keydown'] as const) {
  window.addEventListener(type, () => sound.unlock(), { passive: true });
}

/**
 * A sound the rule scripts asked for. Engine noises are loops meant to run as
 * long as a walk animation does; ours is brief, so they are cut short.
 */
function scriptedSound(file: string): void {
  sound.play(file, { maxSeconds: file.startsWith('move') ? 0.7 : 1.6, gain: file.startsWith('move') ? 0.6 : 1 });
}

// --- undo ---------------------------------------------------------------------

interface Checkpoint {
  state: GameState;
  rng: number;
  hits: number;
  recorded: number;
  /** Enemy units the player to move could see, by identity. */
  seen: Set<number>;
}

/** The position after the last completed action, or at the start of the turn. */
let checkpoint: Checkpoint | null = null;
/** Positions that can be gone back to, oldest first. Cleared whenever something irreversible happens. */
const undoStack: Checkpoint[] = [];
let undoTurn = '';
const undoButton = $<HTMLButtonElement>('#undo');

function takeCheckpoint(): Checkpoint | null {
  if (!game || !rng) return null;
  const mover = game.currentPlayer;
  const seen = new Set<number>();
  for (const unit of game.map.units) {
    if (mover.isEnemyUnit(unit) && unitVisibleToViewer(unit, mover)) seen.add(unit.uid);
  }
  return { state: snapshot(game), rng: rng.getState(), seen, recorded: battleLog?.events.length ?? 0, hits: reports.reduce((n, r) => n + r.length, 0) };
}

/**
 * Whether going from `before` to `after` may be taken back.
 *
 * Undo is for a slip of the finger, not for peeking. So an action stays
 * undoable only while it taught the player nothing: no dice were rolled (the
 * random stream did not move), no shot was fired, no enemy came
 * into view, no ambush was sprung, and under shroud no new ground was
 * uncovered. Moving, waiting, loading, capturing and building all qualify.
 */
function reversible(before: Checkpoint, after: Checkpoint): boolean {
  if (after.state.over || before.rng !== after.rng || after.hits !== before.hits) return false;
  // Some weapons deal fixed damage. Base undo on the order itself so even
  // a blind shot gives no clue about whether a concealed unit was hit.
  const action = battleLog?.events[before.recorded]?.action;
  if (action?.kind === 'building' && !deploymentTile(action) && action.actionId !== 'ACTION_CRYSTALL_HEAL') return false;
  if (action?.kind === 'unit' && ['ACTION_FIRE', 'ACTION_MISSILE', 'ACTION_EXPLODE'].includes(action.actionId)) return false;
  for (const uid of after.seen) if (!before.seen.has(uid)) return false;
  const mover = before.state.currentPlayerIndex;
  if ((after.state.players[mover]?.visionFields.length ?? 0) > (before.state.players[mover]?.visionFields.length ?? 0)) {
    return false;
  }
  const was = before.state.visionMemory?.[mover], now = after.state.visionMemory?.[mover];
  if (was && now) {
    for (let i = 0; i < now.length; i++) if (was[i] === 0 && now[i] !== 0) return false;
  }
  return true;
}

/** Called when the turn changes hands or a match starts: nothing before this can be undone. */
function resetUndo(): void {
  undoStack.length = 0;
  checkpoint = takeCheckpoint();
  syncUndo();
}

/** Called after each of the player's own actions. */
function recordUndo(): void {
  const before = checkpoint;
  const after = takeCheckpoint();
  checkpoint = after;
  if (!before || !after) { undoStack.length = 0; syncUndo(); return; }
  // Cancelling a menu ends up here too; a position that did not change is not a step.
  if (JSON.stringify(before.state) === JSON.stringify(after.state)) return;
  if (reversible(before, after)) undoStack.push(before);
  else undoStack.length = 0;
  syncUndo();
}

function syncUndo(): void {
  const available = undoStack.length > 0 && !aiRunning && !currentSeatIsAI() && !game?.over;
  undoButton.hidden = !available;
}

function undo(): void {
  if (!game || !rng || aiRunning || sceneLoading || currentSeatIsAI() || game.over) return;
  const previous = undoStack.pop();
  if (!previous) return;
  renderer.clearAnimations();
  restore(game, previous.state);
  rng.setState(previous.rng);
  if (battleLog) battleLog.events.length = previous.recorded;
  checkpoint = previous;
  resetInteraction();
  syncBoard();
  syncTurn();
  autosave();
  statusEl.textContent = 'Move undone';
  sound.play('cancel.wav');
  syncUndo();
  requestRender();
}
undoButton.addEventListener('click', undo);

// --- overview ---------------------------------------------------------------

const minimapEl = $<HTMLCanvasElement>('#minimap');
let minimapBase: { scene: Scene; cell: number; image: HTMLCanvasElement } | null = null;

/**
 * A small overview in the corner, shown only when the board does not fit the
 * screen. It marks who holds what, the units the viewer can see, and the part
 * of the map on screen; tapping or dragging on it moves the camera there.
 */
function drawMinimap(): void {
  if (sceneLoading) { minimapEl.hidden = true; return; }
  const scene = renderer.scene;
  const camera = renderer.camera;
  const band = canvas.clientHeight - camera.insets.top - camera.insets.bottom;
  const fits = !scene || (renderer.worldWidth * camera.scale <= canvas.clientWidth + 1
    && renderer.worldHeight * camera.scale <= band + 1);
  minimapEl.hidden = fits;
  if (fits || !scene) return;

  if (minimapBase?.scene !== scene) {
    const cell = Math.max(2, Math.floor(overviewCell(scene, 132, 100)));
    const image = document.createElement('canvas');
    image.width = scene.width * cell;
    image.height = scene.height * cell;
    // Terrain only: buildings and units change, and are drawn fresh below.
    drawOverview(image.getContext('2d')!, scene, cell, { buildings: [], units: [] });
    minimapBase = { scene, cell, image };
    minimapEl.width = image.width;
    minimapEl.height = image.height;
  }
  const { cell, image } = minimapBase;
  const ctx = minimapEl.getContext('2d')!;
  ctx.drawImage(image, 0, 0);
  // The renderer already filters units. Mask unexplored terrain and buildings last.
  const buildings = game ? [] as Array<{ x: number; y: number; owner: number }> : scene.buildings;
  if (game) {
    for (let y = 0; y < game.map.height; y++) {
      for (let x = 0; x < game.map.width; x++) {
        const building = game.map.getTerrain(x, y).getBuilding();
        if (building) buildings.push({ x, y, owner: building.getOwner()?.getPlayerID() ?? -1 });
      }
    }
  }
  drawOverviewMarks(ctx, scene, cell, { buildings, units: renderer.liveUnits ?? scene.units }, renderer.fog);

  // The part of the board between the bars.
  const topLeft = camera.screenToWorld(0, camera.insets.top);
  const bottomRight = camera.screenToWorld(canvas.clientWidth, canvas.clientHeight - camera.insets.bottom);
  const k = cell / 16;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(
    Math.max(0.75, topLeft.x * k), Math.max(0.75, topLeft.y * k),
    Math.min(image.width - 1.5, (bottomRight.x - topLeft.x) * k),
    Math.min(image.height - 1.5, (bottomRight.y - topLeft.y) * k));
}

function minimapJump(event: PointerEvent): void {
  if (!minimapBase) return;
  const rect = minimapEl.getBoundingClientRect();
  const k = 16 / minimapBase.cell * (minimapEl.width / rect.width);
  renderer.camera.x = (event.clientX - rect.left) * k;
  renderer.camera.y = (event.clientY - rect.top) * k;
  requestRender();
}
minimapEl.addEventListener('pointerdown', event => {
  minimapEl.setPointerCapture(event.pointerId);
  minimapJump(event);
  event.preventDefault();
});
minimapEl.addEventListener('pointermove', event => { if (event.buttons || event.pointerType === 'touch') minimapJump(event); });

// --- presentation ---------------------------------------------------------

const PLAYER_COLORS = ['#ff6b4a', '#58a6ff', '#3fb950', '#d29922', '#bc8cff', '#7ee787'];
const playerColor = (index: number) => PLAYER_COLORS[index % PLAYER_COLORS.length];

/**
 * Observer choice, only offered when every seat is an AI.
 *
 * `null` means omniscient — draw the board with no fog at all. A number locks
 * the view to that seat's knowledge. Watching an AI-vs-AI game under the
 * *current* seat's fog is the one thing that is never useful: the view flips
 * every turn, so nothing on screen is comparable to what was there a moment ago.
 * Omniscient is the default because it is what studying a game wants; locking to
 * a seat answers the different question of what that AI could actually see when
 * it made a choice.
 */
let observerSeat: number | null = null;

/** True when nobody is playing — the only case where an observer view applies. */
function isSpectating(): boolean {
  return !!config && config.seats.every(seat => seat.controller === 'ai');
}

/**
 * Whose fog the board is drawn under. Not simply the current player: while an
 * AI seat plays, its view would print everything the machine knows — its own
 * hidden units included — onto the watching human's screen (fogViewerIndex).
 */
function fogViewer() {
  if (!game) return null;
  if (isSpectating()) {
    if (observerSeat === null) return null;   // omniscient
    return game!.map.players[observerSeat] ?? null;
  }
  const seat = fogViewerIndex(
    game!.currentPlayerIndex,
    game!.map.players.length,
    index => config?.seats[index]?.controller !== 'ai',
    index => game!.map.players[index]?.isDefeated ?? true,
  );
  return game!.map.players[seat] ?? game!.currentPlayer;
}

/** Cycles omniscient -> seat 0 -> seat 1 -> ... -> omniscient. */
function cycleObserver(): void {
  renderer.clearAnimations();
  tacticalPanel.hide();
  if (!isSpectating() || !game) return;
  observerSeat = nextObserverSeat(
    observerSeat,
    game.map.players.length,
    seat => game!.map.players[seat]?.isDefeated ?? true,
  );
  syncBoard();
  syncObserver();
  requestRender();
}

/**
 * The observer control, which is the only place this mode is visible.
 *
 * It lives on a button rather than in the status line because `describe()`
 * rewrites the status on every tile tap, so a hint there disappears the moment
 * you touch the board — and a keyboard shortcut alone is no use on a phone,
 * which is where this app mostly gets played.
 */
function syncObserver(): void {
  const spectating = isSpectating();
  observerButton.hidden = !spectating;
  if (!spectating) return;
  observerButton.textContent = observerSeat === null
    ? '👁 All'
    : `👁 P${observerSeat + 1}`;
  observerButton.style.color = observerSeat === null
    ? '' : playerColor(observerSeat);
}

const updateBoard = boardView(renderer, sprites);

function syncBoard(): void {
  if (!game || !scene || !rng) {
    renderer.liveBuildings = null;
    renderer.liveUnits = null;
    return;
  }
  updateBoard(game, scene, rng, fogViewer(), options.dimSpent, isSpectating());
}

/** The colour a seat is drawn in on the board, which is the map's, not a fixed palette. */
const seatColor = (index: number) => scene?.players[index]?.color ?? playerColor(index);

/**
 * Day, and every player's funds — whose turn it is at a glance, and whether
 * the opponent can afford that tank. The active seat also shows what it earns
 * per day; funds are public in Advance Wars, fog or not.
 */
function renderHud(): void {
  if (!game) return;
  const day = document.createElement('span');
  day.className = 'hud-day';
  day.textContent = `Day ${game.day}`;
  const seats = game.map.players.map((player, index) => {
    const seat = document.createElement('span');
    const active = index === game!.currentPlayerIndex;
    seat.className = `hud-seat${active ? ' hud-seat--active' : ''}${player.isDefeated ? ' hud-seat--out' : ''}`;
    seat.style.setProperty('--seat', seatColor(index));
    const dot = document.createElement('i');
    const name = document.createElement('b');
    name.textContent = `P${index + 1}`;
    const money = document.createElement('span');
    money.textContent = funds(player.funds);
    seat.append(dot, name, money);
    if (active && !player.isDefeated) {
      const income = document.createElement('small');
      income.textContent = `+${Math.round(game!.calcIncome(player)).toLocaleString('en-US')}`;
      income.title = 'Income per day';
      seat.append(income);
    }
    const seen = player.units.filter(unit => unitVisibleToViewer(unit, fogViewer())).length;
    seat.title = `P${index + 1}: ${seen} visible units`;
    return seat;
  });
  const strip = document.createElement('span');
  strip.className = 'hud-seats';
  strip.append(...seats);
  turnEl.replaceChildren(day, strip);
  const active = seats[game.currentPlayerIndex];
  if (active && strip.scrollWidth > strip.clientWidth) {
    strip.scrollLeft = active.offsetLeft - strip.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2;
  }
}

const pass = $<HTMLDialogElement>('#pass');
const report = $<HTMLDialogElement>('#report');
let reports: Strike[][] = [[], []];

function sharedGame() {
  return config && config.seats.length >= 2 && config.seats.every(s => s.controller === 'human');
}

function coverBoard() {
  if (!game || game.over || !sharedGame() || !config?.passDevice) return;
  const seat = game.currentPlayerIndex;
  $('#passDay').textContent = 'DAY ' + game.day;
  $('#recipient').textContent = 'Pass to Player ' + (seat + 1);
  pass.style.setProperty('--seat', seatColor(seat));
  renderer.camera.fit(renderer.worldWidth, renderer.worldHeight);
  pass.showModal();
}

pass.oncancel = event => event.preventDefault();
$('#ready').onclick = () => {
  pass.close();
  autosave();
  if (renderer.impacts.length) report.showModal();
};
$('#hits').onclick = () => report.showModal();
$('#reviewDone').onclick = () => report.close();

function syncReport() {
  const hits = game && !currentSeatIsAI() ? reports[game.currentPlayerIndex] : [];
  $('#hits').hidden = !hits.length;
  $('#hits').textContent = hits.length + (hits.length === 1 ? ' hit' : ' hits');
  renderer.impacts = [];
  $('#strikes').replaceChildren(...hits.map(hit => {
    const { x, y } = hit;
    let index = renderer.impacts.findIndex(p => p.x === x && p.y === y);
    if (index < 0) index = renderer.impacts.push({ x, y }) - 1;
    const row = document.createElement('button');
    const badge = document.createElement('b');
    badge.textContent = String(index + 1);
    const description = document.createElement('span');
    const source = document.createElement('small');
    source.textContent = hit.source;
    description.append(hit.target + ' · ' + (x + 1) + ', ' + (y + 1), source);
    const damage = document.createElement('strong');
    damage.textContent = hit.destroyed ? 'Destroyed' : '−' + hit.loss + ' HP';
    row.append(badge, description, damage);
    row.onclick = () => {
      report.close();
      renderer.camera.x = x * 16 + 8;
      renderer.camera.y = y * 16 + 8;
      renderer.camera.clampTo(renderer.worldWidth, renderer.worldHeight);
      renderer.addEffect(x, y, damage.textContent!, '#ff9988', 0);
      syncTurn();
      requestRender();
    };
    return row;
  }));
}

const turnToast = $('#turnToast');
let announcedTurn = '';

/**
 * Says whose turn it is when it changes. Without it a hand-over is a number
 * changing in the corner, and after an AI turn it is easy not to notice that
 * the board is yours again.
 */
function announceTurn(): void {
  if (!game || game.over) { turnToast.hidden = true; return; }
  const key = `${sceneLoadVersion}:${game.day}:${game.currentPlayerIndex}`;
  if (key === announcedTurn) return;
  const first = announcedTurn === '' || !announcedTurn.startsWith(`${sceneLoadVersion}:`);
  announcedTurn = key;
  // A freshly loaded or resumed match needs no fanfare.
  if (first) return;
  const index = game.currentPlayerIndex;
  const who = currentSeatIsAI() ? `P${index + 1} (computer)` : `P${index + 1} — your move`;
  turnToast.replaceChildren();
  const day = document.createElement('small');
  day.textContent = `Day ${game.day}`;
  const name = document.createElement('strong');
  name.textContent = who;
  turnToast.append(day, name);
  turnToast.style.setProperty('--seat', seatColor(index));
  turnToast.hidden = false;
  // Restart the CSS animation for back-to-back hand-overs.
  turnToast.classList.remove('turn-toast--show');
  void turnToast.offsetWidth;
  turnToast.classList.add('turn-toast--show');
}
turnToast.addEventListener('animationend', () => { turnToast.hidden = true; });

function syncTurn(): void {
  if (!game) {
    turnEl.textContent = '';
    endTurnButton.disabled = true;
    endTurnButton.hidden = true;
    nextUnitButton.hidden = true;
    observerButton.hidden = true;
    return;
  }
  renderHud();
  announceTurn();
  const turnKey = `${sceneLoadVersion}:${game.day}:${game.currentPlayerIndex}`;
  const changed = turnKey !== undoTurn;
  if (changed) {
    const started = undoTurn !== '' && undoTurn.startsWith(`${sceneLoadVersion}:`);
    undoTurn = turnKey;
    syncReport();
    resetUndo();
    if (started && !currentSeatIsAI() && !game.over) sound.play('player_turn.wav');
  }
  syncUndo();
  endTurnButton.hidden = false;
  const pending = game.pendingUnits();
  const human = !currentSeatIsAI() && !game.over;
  const bases = !pending.length && human ? readyBases(game) : [];
  endTurnButton.textContent = 'End turn';
  nextUnitButton.hidden = false;
  nextUnitButton.disabled = !human || (!pending.length && !bases.length) || aiRunning || sceneLoading || renderer.isAnimating;
  endTurnButton.disabled = !human || aiRunning || sceneLoading || renderer.isAnimating;
  nextUnitButton.textContent = pending.length ? `Next (${pending.length})` : bases.length ? `Base (${bases.length})` : 'Next';
  nextUnitButton.title = bases.length ? 'Next affordable production site (N)' : 'Next unmoved unit (N)';
  if (changed && human) {
    lastCycledAt = null;
    focusTurn(renderer.camera, game, pending.length ? pending : bases);
  }
  syncObserver();
}

/**
 * Units still awaiting orders, in a stable reading order.
 *
 * Row-major rather than spawn order: cycling should feel like sweeping the
 * board, and unit order otherwise shifts as things are built and destroyed.
 */
let lastCycledAt: { x: number; y: number } | null = null;

function pendingInReadingOrder(): Unit[] {
  if (!game) return [];
  return game.pendingUnits().sort((a, b) => (a.y - b.y) || (a.x - b.x));
}

/**
 * Selects the next unit with orders left, wrapping around, and brings it into
 * view. Picking one up this way behaves exactly as tapping it does.
 */
function cycleToNextUnit(): void {
  if (renderer.isAnimating) return;
  if (!game || aiRunning || currentSeatIsAI() || game.over) return;
  const pending = pendingInReadingOrder();
  const choices = pending.length ? pending : readyBases(game);
  if (!choices.length) return;

  // Resume from where the sweep last stopped, tracked as a board position
  // rather than a unit: the unit we stopped on has usually taken its orders by
  // the next press, and looking it up by id would send us back to the top.
  const from = game.selected ?? lastCycledAt;
  const next = (from && choices.find(u => u.y > from.y || (u.y === from.y && u.x > from.x)))
    ?? choices[0];
  lastCycledAt = { x: next.x, y: next.y };

  resetInteraction();
  renderer.selected = { x: next.x, y: next.y };
  centreOn(renderer.camera, next, game.map.width, game.map.height);
  describe(next);
  if (!pending.length) {
    openBuildMenu(renderer.camera.worldToScreen(next.x * 16 + 8, next.y * 16 + 8), next);
  } else if (game.select(next.x, next.y)) {
    mode = 'moving';
    actor = game.selected;
    showRange();
  }
  requestRender();
}

/** Where the selected unit can go: a light wash with a crisp border, so the terrain stays readable. */
const RANGE_EDGE = '#f0f6fc';

function showRange(): void {
  if (!game?.range) { renderer.highlights = []; return; }
  renderer.highlights = actionableTiles(game.range).map(tile => ({
    x: tile.x, y: tile.y, color: '#ffffff', edge: RANGE_EDGE, selectable: true,
    // A tile the unit can act on but not stop at (an ally stands there) is fainter.
    alpha: tile.canStop ? 0.24 : 0.1,
  }));
}

function showTargets(targets: Array<{ x: number; y: number; kind?: string }>): void {
  // Structures are tinted differently from units so it is clear what is being
  // shot at — a pipe seam looks nothing like a target otherwise.
  renderer.highlights = targets.map(t => {
    const color = t.kind && t.kind !== 'unit' ? '#d29922' : '#f85149';
    return { x: t.x, y: t.y, color, alpha: 0.4, edge: color };
  });
}

const displayName = (id: string) => scriptName(id, registry);

/** Thousands separators, so 16000 does not have to be counted. */
const funds = (value: number) => `${Math.round(value).toLocaleString('en-US')} G`;

function idlePrompt(): string {
  if (!game || currentSeatIsAI() || game.over) return '—';
  if (!game.pendingUnits().length && readyBases(game).length) {
    return game.currentPlayer.units.length ? 'Choose a base to deploy reinforcements' : 'Tap Base to deploy your first unit';
  }
  return 'Select a unit';
}

function describe(tile: { x: number; y: number } | null): void {
  tacticalPanel.hide();
  if (!scene || !tile) { statusEl.textContent = idlePrompt(); return; }
  const viewer = fogViewer();
  if (fogEnabled() && viewer?.getFieldVisibleType(tile.x, tile.y) === GameEnums.VisionType_Shrouded) {
    statusEl.textContent = 'Unexplored';
    return;
  }
  // Most specific first: the unit, then what it stands on.
  const parts: string[] = [];
  const unit = game?.unitAt(tile.x, tile.y);
  if (unit && unitVisibleToViewer(unit, viewer)) {
    tacticalPanel.showUnit(game!, unit, tile);
    parts.push(`${displayName(unit.getUnitID())} (P${unit.getOwner().getPlayerID() + 1})`);
    parts.push(`${Math.ceil(unit.getHp())} HP`);
    if (unit.getLoadedUnitCount() > 0) {
      parts.push(`carrying ${unit.getLoadedUnitCount()}/${unit.getLoadingPlace()}`);
    }
    // Construction and capture share the same progress counter.
    if (unit.getCapturePoints() > 0) parts.push(`${unit.canCapture() ? 'capturing' : 'building'} ${unit.getCapturePoints()}/20`);
    if (unit.hasMoved) parts.push('done');
    if (unit === inspected) {
      parts.push(unit.canMoveAndFire() ? 'reach shown' : 'firing range shown');
    }
  }
  const building = game?.map.getTerrain(tile.x, tile.y).getBuilding();
  if (building) {
    const owner = building.getOwner();
    parts.push(`${displayName(building.getBuildingID())} — ${owner ? `P${owner.getPlayerID() + 1}` : 'neutral'}`);
  } else {
    parts.push(displayName(game?.map.getTerrain(tile.x, tile.y).terrainID ?? terrainAt(scene, tile.x, tile.y)));
  }
  statusEl.textContent = parts.join(' · ');
  statusEl.title = `Tile ${tile.x}, ${tile.y}`;
}

// --- context menu ---------------------------------------------------------

interface MenuItem { label: string; detail?: string; disabled?: boolean; icon?: HTMLElement; run?(): void; }

/** Sprite layers a unit type would be drawn with for a player, without building one. */
const rosterSprites = new Map<string, Unit['sprites']>();
function spritesForUnitType(unitID: string, player: Player): Unit['sprites'] {
  if (!game) return [];
  const key = `${unitID}:${player.getPlayerID()}:${player.getArmy()}`;
  let layers = rosterSprites.get(key);
  if (!layers) {
    const probe = game.map.previewUnit(unitID, player, -1, -1);
    try { registry?.[unitID]?.loadSprites?.(probe, game.map); } catch { /* no artwork */ }
    layers = probe.sprites;
    rosterSprites.set(key, layers);
  }
  return layers;
}

/** One of Commander Wars' own interface icons, by sprite id; blank if the artwork is not shipped. */
function spriteIcon(id: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.className = 'menu-icon menu-icon--action';
  canvas.width = 24;
  canvas.height = 24;
  canvas.setAttribute('aria-hidden', 'true');
  void sprites.get(id).then(sprite => {
    const ctx = canvas.getContext('2d');
    if (!ctx || !sprite) return;
    ctx.imageSmoothingEnabled = false;
    const scale = Math.min(24 / sprite.frameWidth, 24 / sprite.frameHeight);
    const w = sprite.frameWidth * scale, h = sprite.frameHeight * scale;
    ctx.drawImage(sprite.image, 0, 0, sprite.frameWidth, sprite.frameHeight, (24 - w) / 2, (24 - h) / 2, w, h);
  }).catch(() => { /* no artwork: the label stands alone */ });
  return canvas;
}

/** A small recoloured picture of a unit type, for menus. */
function unitIcon(unitID: string, player: Player): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.className = 'menu-icon';
  canvas.width = 32;
  canvas.height = 32;
  canvas.setAttribute('aria-hidden', 'true');
  const table = scene?.players[player.getPlayerID()]?.colorTable;
  void Promise.all(spritesForUnitType(unitID, player).map(layer =>
    (table && layer.id.endsWith('+mask') ? sprites.getRecolored(layer.id, table) : sprites.get(layer.id))
      .catch(() => null),
  )).then(layers => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    for (const sprite of layers) {
      if (!sprite) continue;
      const scale = Math.min(30 / sprite.frameWidth, 30 / sprite.frameHeight);
      const w = sprite.frameWidth * scale, h = sprite.frameHeight * scale;
      ctx.drawImage(sprite.image, 0, 0, sprite.frameWidth, sprite.frameHeight, (32 - w) / 2, 31 - h, w, h);
    }
  });
  return canvas;
}

function openMenu(screen: { x: number; y: number }, items: MenuItem[]): void {
  if (items.length === 0) { closeMenu(); return; }
  menuEl.replaceChildren(...items.map(item => {
    if (item.label === '-') {
      const sep = document.createElement('div');
      sep.className = 'sep';
      return sep;
    }
    const button = document.createElement('button');
    button.type = 'button';
    if (item.icon) button.append(item.icon);
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = item.label;
    button.append(label);
    if (item.detail) {
      const cost = document.createElement('span');
      cost.className = 'cost';
      cost.textContent = item.detail;
      button.append(cost);
    }
    if (item.disabled) button.disabled = true;
    else button.addEventListener('click', () => { sound.play('okay.wav', { gain: 0.7 }); closeMenu(); item.run?.(); });
    return button;
  }));
  menuEl.hidden = false;

  // Fit it to the band between the two bars before measuring, so a long build
  // list becomes a scrolling menu instead of one that runs off the screen. The
  // bars are measured rather than assumed: that picks up their real height and
  // the safe-area padding they already carry on a notched phone.
  const gap = 8;
  const top = $('.bar--top').getBoundingClientRect().bottom + gap;
  const bottom = $('.bar--bottom').getBoundingClientRect().top - gap;
  const left = gap + safeInset('--safe-left');
  const right = window.innerWidth - gap - safeInset('--safe-right');
  menuEl.style.maxHeight = `${Math.max(MIN_MENU_HEIGHT, bottom - top)}px`;

  // Clamp low-then-high: on a screen too short for the menu the upper bound
  // goes past the lower one, and the tap position must lose to the top edge.
  const rect = menuEl.getBoundingClientRect();
  const x = clamp(screen.x + 12, left, Math.max(left, right - rect.width));
  const y = clamp(screen.y + 12, top, Math.max(top, bottom - rect.height));
  menuEl.style.left = `${x}px`;
  menuEl.style.top = `${y}px`;
}

/** Enough for two or three rows; below this, scrolling beats vanishing. */
const MIN_MENU_HEIGHT = 120;

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

/** Reads a safe-area inset, which env() only exposes to CSS. */
function safeInset(name: string): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name);
  return Number.parseFloat(raw) || 0;
}

function closeMenu(): void {
  menuEl.hidden = true;
  menuEl.replaceChildren();
}

function resetInteraction(): void {
  tacticalPanel.hide();
  mode = 'idle';
  inspected = null;
  actor = null;
  destination = null;
  pickFields = [];
  buildingPlan = null;
  unitPlan = null;
  game?.cancelAction();
  game?.clearSelection();
  renderer.highlights = [];
  renderer.path = [];
  renderer.selected = null;
  closeMenu();
}

/** Rules resolve synchronously; animation only interpolates their visible result. */
function presentAction<T extends boolean | ActionStep>(order: ActionDescriptor, run: () => T): T {
  if (!game) return run();
  const unit = order.kind === 'unit' ? game.map.getUnitByUid(order.uid) : null;
  const to = order.kind === 'unit' ? order.to : order.kind === 'building' ? order.at : null;
  const finishOrder = battleLog && rng && recordOrder(game, rng, order, battleLog);
  const recordHits = incomingFire(game, unit, to, i => config?.seats[i]?.controller === 'human', displayName);
  const finish = captureFeedback(game, renderer.liveUnits ?? [], unit, to);
  // The scripts' sounds are heard only for an action the person watching may
  // witness: their own, or one by a unit they can see. Anything else — and
  // every action an AI merely considers — runs with no listener.
  const watcher = fogViewer();
  const audible = !currentSeatIsAI() || !watcher
    || (unit ? unitVisibleToViewer(unit, watcher) : to && watcher.getFieldVisible(to.x, to.y));
  soundBus.sink = audible && !speed.instant ? scriptedSound : null;
  let result: T;
  try { result = run(); } finally { soundBus.sink = null; }
  if (result !== true && (typeof result === 'boolean' || result.kind !== 'done')) return result;
  finishOrder?.();
  const feedback = finish();
  recordHits(reports);
  syncBoard();
  if (speed.instant) { requestRender(); return result; }
  animateFeedback(game, renderer, fogViewer(), feedback, text => {
    if (text === 'TRAP!') sound.play('trap.wav');
    else if (text === 'CAPTURED') sound.play('capture_ally.wav');
    else if (text.startsWith('CAPTURE')) sound.play('capture.wav', { maxSeconds: 1.2 });
    else if (text.endsWith('HP')) sound.play('cannon_weapon_fire.wav', { gain: 0.8 });
  });
  requestRender();
  return result;
}

// --- interaction ----------------------------------------------------------

function openActionMenu(screen: { x: number; y: number }): void {
  if (!game || !actor || !destination) return;
  const items: MenuItem[] = game.availableActions(actor, destination).map(option => ({
    label: option.id === 'ACTION_BUILD_TEMP_AIRPORT' ? 'Build temporary airfield'
      : option.id === 'ACTION_BUILD_TEMP_HARBOUR' ? 'Build temporary harbour'
      : option.label,
    icon: option.icon ? spriteIcon(option.icon) : undefined,
    run: () => runAction(option.id),
  }));

  if (destination.x === actor.x && destination.y === actor.y) items.push(...specialItems(destination));
  items.push({ label: '-' }, { label: 'Cancel', run: cancelOrder });
  mode = 'choosing';
  openMenu(screen, items);
}

function runAction(actionID: string): void {
  if (!game || !actor || !destination) return;

  if (actionID === 'ACTION_FIRE') {
    // Fire needs a target, so move first and then aim.
    const targets = game.attackTargets(actor, destination);
    if (targets.length === 0) { resetInteraction(); requestRender(); return; }
    mode = 'targeting';
    showTargets(targets);
    renderer.path = [];
    statusEl.textContent = 'Pick a target';
    requestRender();
    return;
  }

  // Everything else goes through the generic multi-step driver: single-step
  // actions finish immediately, the rest ask for a tile or a menu choice.
  unitPlan = { kind: 'unit', uid: actor.uid, to: { ...destination }, actionId: actionID };
  handleStep(presentAction(unitPlan, () => game!.beginAction(actionID, actor!, destination!)));
}

function answerStep(input: string | Point): void {
  if (!unitPlan || !game) return;
  (unitPlan.steps ??= []).push(input);
  handleStep(presentAction(unitPlan, () => typeof input === 'string'
    ? game!.provideMenu(input) : game!.provideField(input.x, input.y)));
}

/** Both controllers finish the turn through the same recording boundary. */
function finishTurn(): void {
  if (!game || game.over) return;
  const finish = battleLog && rng && recordOrder(game, rng, { kind: 'endTurn' }, battleLog);
  lastCycledAt = null;
  reports[game.currentPlayerIndex] = [];
  game.endTurn();
  finish?.();
}

/** Presents whatever the action needs next, or finishes the turn action. */
function handleStep(step: ActionStep): void {
  if (!game) return;
  switch (step.kind) {
    case 'field':
      mode = 'picking';
      pickFields = step.fields;
      renderer.highlights = step.fields.map(f => ({ x: f.x, y: f.y, color: '#ffd23f', selectable: true }));
      renderer.path = [];
      statusEl.textContent = unitPlan?.actionId === 'ACTION_UNLOAD'
        ? 'Pick a drop tile or tap elsewhere to cancel' : 'Pick a target tile';
      requestRender();
      return;

    case 'menu': {
      mode = 'picking';
      const items: MenuItem[] = step.entries.map(entry => ({
        label: unitPlan?.actionId === 'ACTION_UNLOAD' && entry.actionID === 'ACTION_WAIT'
          ? (unitPlan.steps?.length ? 'Finish unloading' : 'Move without unloading') : entry.text || entry.actionID,
        detail: entry.cost ? `${entry.cost}G` : undefined,
        run: () => answerStep(entry.actionID),
      }));
      items.push({ label: '-' }, { label: 'Cancel', run: cancelOrder });
      const anchor = destination
        ? renderer.camera.worldToScreen(destination.x * 16 + 8, destination.y * 16 + 8)
        : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
      openMenu(anchor, items);
      return;
    }

    case 'done':
      afterTurnAction();
      return;
    default:
      resetInteraction();
      requestRender();
  }
}

let pickFields: Array<{ x: number; y: number }> = [];

function afterTurnAction(): void {
  $('#quick').hidden = true;
  resetInteraction();
  statusEl.textContent = idlePrompt();
  syncTurn();
  recordUndo();
  checkBanner();
  autosave();
  requestRender();
  void maybeRunAI();
}

/** Is the seat currently to move played by the computer? */
function currentSeatIsAI(): boolean {
  if (!game || !config) return false;
  return config.seats[game.currentPlayerIndex]?.controller === 'ai';
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const pauseDialogs = [picker, setup, settingsDialog, ...['library', 'summary', 'replay'].map(id => $<HTMLDialogElement>('#' + id))];
const paused = () => pauseDialogs.some(dialog => dialog.open);

/**
 * Brings what the computer is about to do into view. Only for things the
 * person watching may see: scrolling to a hidden unit would give away where it
 * is as surely as drawing it.
 */
function followAction(action: Parameters<typeof applyAction>[1]): void {
  if (!game || action.kind === 'endTurn') return;
  const viewer = fogViewer();
  let focus: { x: number; y: number };
  if (action.kind === 'unit') {
    const unit = game.map.getUnitByUid(action.uid);
    if (!unit || !unitVisibleToViewer(unit, viewer)) return;
    focus = action.target ?? action.to;
  } else {
    focus = action.at;
  }
  if (viewer && !viewer.getFieldVisible(focus.x, focus.y)) return;
  const camera = renderer.camera;
  const wx = focus.x * 16 + 8, wy = focus.y * 16 + 8;
  if (camera.shows(wx, wy, 48)) return;
  camera.x = wx;
  camera.y = wy;
  camera.clampTo(renderer.worldWidth, renderer.worldHeight);
  requestRender();
}

async function maybeRunAI(): Promise<void> {
  if (starting || !game || !env || aiRunning || sceneLoading || game.over || paused()) return;
  if (!currentSeatIsAI()) return;

  aiRunning = true;
  speed.active(true);
  const runningGame = game;
  const runningEnv = env;
  const version = sceneLoadVersion;
  const isCurrent = () => !sceneLoading && version === sceneLoadVersion && game === runningGame;
  endTurnButton.disabled = true;
  statusEl.textContent = `P${game.currentPlayerIndex + 1} is thinking…`;

  try {
    let guard = 0;
    let acting = -1;
    while (isCurrent() && game && !game.over && currentSeatIsAI() && guard++ < 500) {
      while (isCurrent() && paused()) await wait(60);
      if (!isCurrent()) return;
      const seat = agentFor(game.currentPlayerIndex);
      if (acting !== game.currentPlayerIndex) {
        acting = game.currentPlayerIndex;
        await seat.beginTurn?.(runningEnv);
        if (!isCurrent()) return;
      }
      const chosen = await selectOrder(seat, runningEnv);
      while (isCurrent() && paused()) await wait(60);
      if (!isCurrent()) return;

      if (!speed.instant) followAction(chosen);
      if (chosen.kind === 'endTurn' || !presentAction(chosen, () => applyAction(game!, chosen))) {
        if (chosen.kind !== 'endTurn') console.warn('AI order failed, ending turn', chosen);
        finishTurn();
        resetInteraction();
        syncBoard();
        syncTurn();
        checkBanner();
        autosave();
        requestRender();
        if (currentSeatIsAI()) await wait(speed.delay);
        break;
      }

      resetInteraction();
      syncTurn();
      checkBanner();
      autosave();
      requestRender();
      do { await wait(speed.delay); } while (isCurrent() && renderer.isAnimating);
    }
  } finally {
    aiRunning = false;
    speed.active(false);
    if (!sceneLoading) {
      endTurnButton.disabled = false;
      checkBanner();
      syncTurn();
      // Clear the "thinking" line; the AI leaves no selection behind.
      describe(renderer.selected);
      requestRender();
    }
    // Consecutive AI seats hand off to each other.
    if (!sceneLoading && currentSeatIsAI() && game && !game.over) void maybeRunAI();
  }
}

let buildingPlan: BuildingOrder | null = null;

function cancelOrder(): void {
  resetInteraction();
  statusEl.textContent = idlePrompt();
  requestRender();
}

function specialItems(tile: Point): MenuItem[] {
  return game ? buildingOrders(game, tile).map(({ label, detail, disabled, order }) => ({
    label, detail, disabled, run: () => { resetInteraction(); planBuilding(order); },
  })) : [];
}

function planBuilding(order: BuildingOrder): void {
  if (!game) return;
  const { actionId, at, steps = [] } = order;
  const step = game.probeBuildingAction(at, actionId, steps);
  const title = orderName(game, actionId);
  const deploy = deploymentTile(order);
  const target = [...steps].reverse().find((s): s is Point => typeof s !== 'string') ?? deploy ?? at;
  const anchor = renderer.camera.worldToScreen(target.x * 16 + 8, target.y * 16 + 8);
  const cancel = { label: 'Cancel', run: cancelOrder };
  buildingPlan = order;
  renderer.selected = target;
  renderer.highlights = [];
  mode = 'choosing';
  if (step.kind === 'field') {
    mode = 'picking';
    pickFields = step.fields;
    showTargets(step.fields);
    statusEl.textContent = title + ' · Choose a highlighted tile or tap elsewhere to cancel';
  } else if (step.kind === 'menu') {
    openMenu(anchor, [...step.entries.map(entry => ({
      label: entry.text || entry.actionID, detail: entry.cost ? funds(entry.cost) : undefined,
      run: () => planBuilding({ ...order, steps: [...steps, entry.actionID] }),
    })), cancel]);
  } else if (step.kind === 'done') {
    const unit = game.map.getUnitAt(target.x, target.y);
    const detail = deploy && typeof steps[0] === 'string' ? displayName(steps[0])
      : unit && unitVisibleToViewer(unit, fogViewer()) ? displayName(unit.getUnitID()) : '';
    const color = actionId === 'ACTION_CRYSTALL_HEAL' ? '#3fb950' : '#f85149';
    renderer.highlights = buildingArea(game, order).map(point => ({ ...point, color, alpha: 0.3 }));
    statusEl.textContent = `${title} · ${target.x + 1}, ${target.y + 1}`;
    openMenu(anchor, [{ label: 'Confirm ' + title.toLowerCase(), detail, run: () => {
      if (!game || buildingPlan !== order) return;
      const used = presentAction(order, () => game!.performBuildingAction(at, actionId, steps));
      if (!used) { cancelOrder(); return; }
      renderer.addEffect(at.x, at.y, title.toUpperCase(), '#ffd283');
      afterTurnAction();
    } }, cancel]);
  } else cancelOrder();
  requestRender();
}

function openBuildMenu(screen: { x: number; y: number }, tile: { x: number; y: number }): void {
  if (!game) return;
  const building = game.map.getTerrain(tile.x, tile.y).getBuilding();
  if (!building) return;
  const owner = building.getOwner() ?? game.currentPlayer;
  const items: MenuItem[] = (building.canBuildUnits() ? game.buildOptions(building) : []).map(option => ({
    label: displayName(option.id),
    detail: funds(option.cost),
    icon: unitIcon(option.id, owner),
    disabled: !option.affordable,
    run: () => {
      const built = presentAction({ kind: 'build', at: { x: tile.x, y: tile.y }, unitId: option.id },
        () => game!.buildUnit(tile.x, tile.y, option.id));
      if (!built) { statusEl.textContent = 'Deployment unavailable here'; return; }
      renderer.addEffect(tile.x, tile.y, 'DEPLOYED', '#85e5ac');
      afterTurnAction();
    },
  }));
  items.push(...specialItems(tile));
  if (items.length === 0) return;
  openMenu(screen, items);
}

/**
 * The enemy whose reach is on display. Tapping one is a look, not a move: it
 * changes nothing about the turn, so it is kept apart from `actor`.
 */
let inspected: Unit | null = null;

/**
 * Tiles it can shoot from where it stands, and tiles it must move to first.
 * A danger zone covers a lot of board, so the reach is a light wash and only
 * what is already in range is stated at full strength.
 */
const THREAT_NOW = { color: '#f85149', alpha: 0.5 };
const THREAT_AFTER_MOVE = { color: '#f85149', alpha: 0.22 };

/**
 * Shows what a spotted enemy could hit next turn, if the tapped tile holds one.
 *
 * Only units the current player can actually see: under fog, tapping a tile
 * where an enemy happens to be standing must reveal nothing at all.
 */
function showThreatOf(tile: { x: number; y: number }): boolean {
  if (!game) return false;
  const unit = game.unitAt(tile.x, tile.y);
  if (!unit || !game.currentPlayer.isEnemy(unit.getOwner())) return false;
  if (!unitVisibleToViewer(unit, fogViewer())) return false;

  const threatened = threatenedTiles(game.map, unit, fogViewer() ?? undefined);
  if (threatened.length === 0) return false;      // a transport has no weapon

  inspected = unit;
  renderer.highlights = threatened.map(threat => ({
    x: threat.x, y: threat.y,
    ...(threat.fromHere ? THREAT_NOW : THREAT_AFTER_MOVE),
  }));
  return true;
}

function onTap(screenX: number, screenY: number): void {
  // The board is read-only while the AI is thinking.
  if (aiRunning || sceneLoading || renderer.isAnimating) return;
  const tile = renderer.tileAt(screenX, screenY);
  if (!menuEl.hidden) { cancelOrder(); return; }
  if (!game || !tile) { renderer.selected = tile; describe(tile); requestRender(); return; }

  if (mode === 'targeting' && actor && destination) {
    const targets = game.attackTargets(actor, destination);
    const hit = targets.find(t => t.x === tile.x && t.y === tile.y);
    if (hit) {
      const attackingGame = game;
      const attackingUnit = actor;
      const from = { ...destination };
      renderer.selected = { x: hit.x, y: hit.y };
      battleAnchor = renderer.camera.screenToWorld(screenX, screenY);
      tacticalPanel.showBattle(game, actor, from, hit, () => {
        if (game !== attackingGame || !game.canControl(attackingUnit) || renderer.isAnimating) return;
        const fired = presentAction({
          kind: 'unit', uid: attackingUnit.uid, actionId: 'ACTION_FIRE', to: from, target: { x: hit.x, y: hit.y },
        }, () => attackingGame.attack(attackingUnit, from, hit));
        if (fired) afterTurnAction();
        else { resetInteraction(); requestRender(); }
      }, () => {
        tacticalPanel.hide();
        statusEl.textContent = 'Pick a target';
        requestRender();
      });
      positionBattle();
      tacticalPanel.element.querySelector<HTMLButtonElement>('.tactical-button--fire')?.focus({ preventScroll: true });
      requestRender();
      return;
    }
    resetInteraction();
    requestRender();
    return;
  }

  if (mode === 'picking') {
    if (pickFields.some(f => f.x === tile.x && f.y === tile.y)) {
      if (buildingPlan) planBuilding({ ...buildingPlan, steps: [...(buildingPlan.steps ?? []), tile] });
      else answerStep(tile);
    } else cancelOrder();
    return;
  }

  if (mode === 'moving' && actor && game.range?.tiles.has(`${tile.x},${tile.y}`)) {
    const reachable = game.range.tiles.get(`${tile.x},${tile.y}`)!;
    // Allied-occupied tiles are action targets too — that is how loading and
    // joining work — so the menu opens on anything actionable.
    if (reachable.canAct) {
      destination = { x: tile.x, y: tile.y };
      renderer.path = game.previewPath(tile.x, tile.y);
      renderer.selected = tile;
      openActionMenu({ x: screenX, y: screenY });
      requestRender();
      return;
    }
  }

  // Fresh selection.
  resetInteraction();
  renderer.selected = tile;
  const range = game.select(tile.x, tile.y);
  if (range) {
    mode = 'moving';
    actor = game.selected;
    showRange();
  } else if (showThreatOf(tile)) {
    // Nothing else to do: the overlay is the whole interaction.
  } else if (apparentCanProduceAt(game, tile.x, tile.y)) {
    openBuildMenu({ x: screenX, y: screenY }, tile);
  } else {
    const orders = specialItems(tile);
    if (orders.length) {
      mode = 'choosing';
      openMenu({ x: screenX, y: screenY }, [...orders, { label: 'Cancel', run: cancelOrder }]);
    }
  }
  describe(tile);
  requestRender();
}

new PointerControls(canvas, renderer.camera, {
  onChange: () => { if (!menuEl.hidden) cancelOrder(); requestRender(); },
  onTap,
  onLongPress: () => {
    if (aiRunning || sceneLoading || renderer.isAnimating) return;
    resetInteraction();
    requestRender();
  },
  onHover: (screenX, screenY) => {
    if (mode !== 'moving' || !game?.selected) return;
    const tile = renderer.tileAt(screenX, screenY);
    renderer.path = tile ? game.previewPath(tile.x, tile.y) : [];
    requestRender();
  },
});

endTurnButton.addEventListener('click', () => {
  if (aiRunning || sceneLoading || renderer.isAnimating) return;
  resetInteraction();
  finishTurn();
  syncBoard();
  coverBoard();
  afterTurnAction();
});

nextUnitButton.addEventListener('click', cycleToNextUnit);
observerButton.addEventListener('click', cycleObserver);

window.addEventListener('keydown', event => {
  if (pass.open || report.open) return;
  const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement;
  const dialogOpen = document.querySelector('dialog[open]') !== null;
  if (dialogOpen) return;
  if (!typing && !dialogOpen && !event.repeat && !event.altKey
      && (((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z')
        || (!event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'u'))) {
    undo();
    event.preventDefault();
    return;
  }
  if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
  // Ignore keys typed into the map search box.
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
  if (event.key === 'Escape' && !picker.open && !setup.open && !settingsDialog.open) {
    if (aiRunning || sceneLoading) return;
    renderer.clearAnimations();
    resetInteraction();
    syncTurn(); requestRender(); event.preventDefault(); return;
  }
  if (event.key === 'n' || event.key === 'N') { cycleToNextUnit(); event.preventDefault(); }
  if (event.key === 'v' || event.key === 'V') { cycleObserver(); event.preventDefault(); }
});

// --- game over ------------------------------------------------------------

function checkBanner(): void {
  const over = game?.checkGameOver();
  if (!over) return;
  // A turn limit with no nominated winner defeats everyone, so there may be
  // no survivor to name.
  const winners = game!.map.players.filter(player => player.team === over.winningTeam);
  $('#banner-title').textContent = over.winner < 0 ? 'Draw'
    : winners.length > 1 ? `Team ${over.winningTeam + 1} wins` : `Player ${over.winner + 1} wins`;
  $('#watchBattle').hidden = !battleLog?.events.length;
  $('#banner-text').textContent = over.reason === 'hq-captured' ? 'Enemy HQ captured.'
    : over.reason === 'no-units' ? 'All enemy forces eliminated.'
    : ruleNameFor(over.ruleID);
  if (bannerEl.hidden) sound.play('victory.wav');
  bannerEl.hidden = false;
}
/** Names the rule that ended it, using the script's own wording. */
function ruleNameFor(ruleID: string | null): string {
  return ruleID ? `${displayName(ruleID)}.` : 'The game is over.';
}
$('#banner-close').addEventListener('click', () => { bannerEl.hidden = true; });

// --- loading --------------------------------------------------------------

async function loadScene(id: string, saved?: SavedGame, prepared?: Scene): Promise<void> {
  // Validate a replacement in isolation. An incompatible file must leave the
  // current position, its automation, and the random stream intact.
  let resumed: Game | undefined;
  if (saved) {
    if (!registry || !rng) throw new Error('Game rules are unavailable');
    requireSaveScripts(registry, saved);
    const luck = rng.getState();
    try {
      resumed = new Game(gameMapFromScene(saved.scene, registry, saved.config), registry, animations, {
        victoryRules: saved.config.victoryRules,
        resume: { currentPlayer: saved.state.currentPlayerIndex, day: saved.state.day },
      });
      restoreSave(resumed, rng, saved);
    } finally { rng.setState(luck); }
    config = saved.config;
    currentMapId = saved.mapId;
    observerSeat = null;
  }
  let loaded = false;
  const version = ++sceneLoadVersion;
  setSceneLoading(true);
  resetInteraction();
  renderer.clearAnimations();
  agents.clear();
  battleLog = null;
  game = null;
  env = null;
  syncTurn();
  titleEl.textContent = 'loading…';
  const url = new URL(location.href);
  url.searchParams.set('map', id);
  url.searchParams.delete('new');
  history.replaceState(null, '', url);

  try {
    const loadedScene: Scene = saved?.scene ?? prepared ?? await maps.fetchScene(id);
    if (version !== sceneLoadVersion) return;
    scene = loadedScene;
    await renderer.load(loadedScene);
    if (version !== sceneLoadVersion) return;
    bannerEl.hidden = true;
    reports = saved?.reports ?? scene.players.map(() => []);
    resetInteraction();

    if (registry) {
      config ??= sceneConfig(scene);
      game = resumed ?? new Game(gameMapFromScene(scene!, registry, config), registry, animations,
        { victoryRules: config.victoryRules });
      if (saved && rng) {
        rng.setState(saved.rngState);
        if (saved.passing === true) coverBoard();
        for (const [seat, value] of Object.entries(saved.agentStates ?? {})) {
          const entry = value as { key?: string; state?: unknown };
          if (!entry?.key || entry.key !== config.seats[Number(seat)]?.agent) continue;
          const agent = agentFor(Number(seat));
          if (agent instanceof NormalAi || agent instanceof CoordinatedAi) agent.loadState(entry.state);
        }
      }
      // The script RNG must ride along: explore() rewinds it around simulated
      // battles, and without it the AI's deliberation would consume the luck
      // stream the real game draws from.
      battleLog = saved?.history ?? startHistory(game, !!saved);
      env = new GameEnvironment(game.map, registry,
        { maxFieldChoices: 8, rng: rng ?? undefined }, game);
    } else {
      game = null;
      env = null;
      renderer.liveUnits = null;
    }
    syncBoard();
    syncTurn();

    $('#quick').hidden = !autosaveAllowed || id !== DEFAULT_MAP_ID || !!config?.seats.some(s => s.controller === 'ai')
      || config?.passDevice !== undefined || !battleLog || !!battleLog.partial || !!battleLog.events.length;
    titleEl.textContent = scene.name;
    if (scene.author) {
      const byline = document.createElement('span');
      byline.textContent = ' — ' + scene.author;
      titleEl.append(byline);
    }
    titleEl.title = titleEl.textContent;
    statusEl.textContent = game ? idlePrompt() : `${scene!.width}×${scene!.height} · ${scene!.players.length}P`;

    // Debug affordances: ?select=x,y picks a unit up and ?to=x,y walks it to a
    // destination and opens the action menu, so any board state is reproducible
    // from a URL (and screenshottable headlessly).
    const params = new URL(location.href).searchParams;
    const select = parsePoint(params.get('select'));
    if (game && select && !saved) {
      renderer.selected = select;
      const screenAt = (p: { x: number; y: number }) =>
        renderer.camera.worldToScreen(p.x * 16 + 8, p.y * 16 + 8);

      if (game.select(select.x, select.y)) {
        mode = 'moving';
        actor = game.selected;
        showRange();
      } else if (game.canProduceAt(select.x, select.y)) {
        openBuildMenu(screenAt(select), select);
      }
      describe(select);

      // ?build=UNIT_ID produces a unit at the selected building, for reproducing
      // a board state (and for checking that fresh artwork appears without an
      // extra interaction).
      const buildId = params.get('build');
      if (buildId && game.canProduceAt(select.x, select.y)) {
        game.buildUnit(select.x, select.y, buildId);
        closeMenu();
        syncBoard();
        syncTurn();
      }

      const to = parsePoint(params.get('to'));
      if (to && actor) {
        destination = to;
        renderer.path = game.previewPath(to.x, to.y);
        renderer.selected = to;

        // ?do=ACTION_ID performs the action instead of opening the menu.
        const perform = params.get('do');
        if (perform) {
          // ?repeat=N performs the action N times, refreshing the unit between —
          // a capture needs two ticks before the building changes hands.
          const repeat = Math.max(1, Math.min(Number(params.get('repeat')) || 1, 10));
          for (let i = 0; i < repeat; i++) {
            if (i > 0) {
              actor.hasMoved = false;
              game.select(actor.x, actor.y);
              destination = { x: actor.x, y: actor.y };
            }
            game.performAction(perform, actor, destination ?? to);
          }
          closeMenu();
          syncBoard();
          syncTurn();
          renderer.path = [];
        } else {
          openActionMenu(screenAt(to));
        }
      }
    }
    if (game && !saved && (params.has('do') || params.has('build'))) {
      battleLog = startHistory(game, true);
      resetUndo();
    }
    requestRender();
    loaded = true;
  } finally {
    if (version === sceneLoadVersion) {
      setSceneLoading(false);
      if (loaded && game) {
        checkBanner();
        if (saved) {
          saveStatus(`Resumed the match saved on this device at ${new Date(saved.savedAt).toLocaleString()}.`);
          statusEl.textContent = idlePrompt();
        } else autosave();
      }
      if (loaded) syncTurn();
      if (loaded) void maybeRunAI();
    }
  }
}

let index: IndexEntry[] = [];
let currentMapId = '';
let maps: ReturnType<typeof mapBrowser>;

const viewer = replayViewer(sprites, asset('scripts.json'));
const summary = (save: SavedGame) => showResults(save, viewer.open, registry ?? undefined);
library({
  current: currentSave,
  registry: () => registry,
  beforeOpen() {
    if (aiRunning) return;
    resetInteraction();
    syncBoard();
    requestRender();
  },
  async load(save) {
    await loadScene(save.mapId, save);
    autosaveAllowed = true;
    autosave();
  },
  watch: viewer.open,
  results: summary,
});
$('#statsOpen').onclick = () => {
  const save = currentSave();
  if (save) summary(save);
};
$('#watchBattle').onclick = () => {
  const save = currentSave();
  if (save) void viewer.open(save);
};

// --- game setup -----------------------------------------------------------

let setupRequest = 0;

/** Picking a map opens setup rather than starting immediately. */
async function openSetup(entry: IndexEntry, linked = false, quick = false): Promise<void> {
  const request = ++setupRequest;
  const fromPicker = picker.open;
  let scene: Scene;
  try { scene = await maps.fetchScene(entry.id); }
  catch {
    if (request !== setupRequest) return;
    if (quick && setup.open) $('#setupWarning').textContent = 'Quick play unavailable. Connect and try again.';
    else if (picker.open) maps.error('Map unavailable. Connect and try again.');
    else statusEl.textContent = 'Map unavailable offline. Your current match is safe.';
    return;
  }
  if (request !== setupRequest || (fromPicker && !picker.open) || (quick && !setup.open)) return;
  if (picker.open) picker.close();
  const luck = rng?.getState();
  const current = entry.id === currentMapId && !quick ? config : null;
  try { showSetup(scene, registry, current, linked, startMatch, quick); }
  finally { if (luck !== undefined) rng?.setState(luck); }
}

function parsePoint(value: string | null): { x: number; y: number } | null {
  if (!value) return null;
  const [x, y] = value.split(',').map(Number);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

$('#pick').addEventListener('click', () => { maps?.open(); });
$('#newgame').addEventListener('click', () => {
  const entry = index.find(e => e.id === currentMapId) ?? index[0];
  if (entry) void openSetup(entry);
});
function startMatch(scene: Scene, draft: GameConfig): void {
  rememberSetup(draft);
  config = draft;
  autosaveAllowed = true;
  observerSeat = null;
  currentMapId = scene.id;
  setup.close();
  void loadScene(scene.id, undefined, scene);
}

$('#quick').addEventListener('click', async () => {
  if (!maps || sceneLoading || aiRunning) return;
  const version = sceneLoadVersion;
  try {
    const quick = await maps.fetchScene(QUICK_MAP_ID);
    if (version === sceneLoadVersion && !paused() && !$('#quick').hidden) startMatch(quick, quickConfig(quick));
  } catch { statusEl.textContent = 'Quick play is unavailable. Try Maps.'; }
});

$('#quickPreset').onclick = () => {
  const entry = index.find(item => item.id === QUICK_MAP_ID);
  if (entry) void openSetup(entry, false, true);
};

$('#fit').addEventListener('click', () => {
  renderer.camera.fit(renderer.worldWidth, renderer.worldHeight);
  requestRender();
});

// --- settings -------------------------------------------------------------

$('#settings').addEventListener('click', () => settingsDialog.showModal());
$('#settingsClose').addEventListener('click', () => settingsDialog.close());
$<HTMLInputElement>('#optGrid').addEventListener('change', e => {
  renderer.showGrid = (e.target as HTMLInputElement).checked;
  requestRender();
});
const soundToggle = $<HTMLInputElement>('#optSound');
soundToggle.checked = sound.enabled;
soundToggle.addEventListener('change', () => {
  sound.enabled = soundToggle.checked;
  try { localStorage.setItem(SOUND_KEY, sound.enabled ? 'on' : 'off'); } catch { /* storage unavailable */ }
  if (sound.enabled) { sound.unlock(); sound.play('okay.wav'); }
});

$<HTMLInputElement>('#optDim').addEventListener('change', e => {
  options.dimSpent = (e.target as HTMLInputElement).checked;
  syncBoard();
  requestRender();
});
/** The bars lie over the canvas; tell the camera how much of it they cover. */
function applyInsets(): void {
  renderer.camera.insets = {
    top: $('.bar--top').getBoundingClientRect().bottom,
    bottom: Math.max(0, window.innerHeight - $('.bar--bottom').getBoundingClientRect().top),
  };
}
applyInsets();
window.addEventListener('resize', () => { applyInsets(); renderer.resize(); requestRender(); });
new ResizeObserver(() => {
  document.documentElement.style.setProperty('--tactical-bottom',
    `${window.innerHeight - $('.bar--bottom').getBoundingClientRect().top + 12}px`);
  applyInsets();
  positionBattle();
  requestRender();
}).observe($('.bar--bottom'));

// Idle animation: a few steps a second is all the sprite sheets have, and a
// hidden tab or a reduced-motion preference gets none.
setInterval(() => {
  if (document.hidden || reducedMotion.matches || !scene) return;
  renderer.animationTick++;
  requestRender();
}, 280);

async function main(): Promise<void> {
  const initial = new URL(location.href).searchParams;
  // ?fog=1 starts a fogged game, for headless checks of the vision path.
  const startFogged = initial.get('fog') === '1';
  // ?ai=2 makes seat 2 computer-controlled; ?ai=all makes every seat AI.
  const aiSeats = initial.get('ai');
  sprites.setManifest(await (await fetch(asset('sprites/index.json'))).json());
  index = await (await fetch(asset('scenes/index.json'))).json();
  maps = mapBrowser(index, asset, openSetup);
  try {
    const boot = await bootstrapBrowser(asset('scripts.json'));
    registry = boot.registry;
    animations = boot.animations;
    rng = boot.rng;
    if (boot.report.failed.length) console.warn('scripts failed to load', boot.report.failed);
    console.info(`Commander Wars scripts: ${boot.report.loaded.length} loaded in the browser`);
  } catch (error) {
    console.error('rules engine unavailable, falling back to map viewer', error);
  }

  const requested = initial.get('map');
  const startup = index.find(e => e.id === requested)
    ?? index.find(e => e.id === DEFAULT_MAP_ID)
    ?? index[0];
  let saved: SavedGame | undefined;
  // Only an explicit fresh-start command may bypass a working autosave.
  // Map links and debug controls are otherwise previews when a match exists.
  const explicitStart = initial.get('new') === '1';
  if (registry && !explicitStart) {
    try {
      const result = readSave(localStorage);
      if (result.status === 'ready') saved = result.save;
      else if (result.status === 'invalid') {
        autosaveAllowed = false;
        saveStatus('The previous save could not be read. Use New to replace it.', true);
      }
      else if (result.status === 'unavailable') saveStatus('Autosave unavailable in this browser.', true);
    } catch { saveStatus('Autosave unavailable in this browser.', true); }
  }
  if (saved) {
    try { await loadScene(saved.mapId, saved); }
    catch (error) {
      console.error('Could not resume saved match', error);
      autosaveAllowed = false;
      game = null;
      env = null;
      setSceneLoading(false);
      syncTurn();
      saveStatus('This save could not be resumed. Use New to start a match.', true);
      statusEl.textContent = 'Could not resume match';
    }
  } else if (startup) {
    const scene = await maps.fetchScene(startup.id).catch(error => {
      if (startup.id === DEFAULT_MAP_ID) throw error;
      return maps.fetchScene(DEFAULT_MAP_ID);
    });
    currentMapId = scene.id;
    config = sceneConfig(scene);
    if (startFogged) config.fog = 'war';
    if (aiSeats) {
      const wanted = aiSeats === 'all'
        ? config.seats.map((_, i) => i)
        : aiSeats.split(',').map(n => Number(n) - 1);
      for (const index of wanted) {
        if (config.seats[index]) config.seats[index].controller = 'ai';
      }
    }
    await loadScene(scene.id, undefined, scene);
    if (startup.id !== scene.id) statusEl.textContent = 'Requested map unavailable. Opened a starter map.';
  }

  // ?tap=x,y synthesises a real pointer gesture on a tile, so the whole input
  // path (PointerControls included) can be exercised without a human finger.
  const tapAt = !saved && parsePoint(initial.get('tap'));
  if (tapAt) {
    const screen = renderer.camera.worldToScreen(tapAt.x * 16 + 8, tapAt.y * 16 + 8);
    const rect = canvas.getBoundingClientRect();
    const shared = {
      pointerId: 1, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true,
      clientX: rect.left + screen.x, clientY: rect.top + screen.y,
    };
    canvas.dispatchEvent(new PointerEvent('pointerdown', shared));
    canvas.dispatchEvent(new PointerEvent('pointerup', shared));
  }

  // ?press=<id> clicks a control (optionally N times: ?press=nextunit,3), so
  // button-driven flows can be exercised headlessly too.
  const press = !saved && initial.get('press');
  if (press) {
    const [id, times] = press.split(',');
    const button = document.getElementById(id);
    for (let i = 0; i < Math.max(1, Math.min(Number(times) || 1, 20)); i++) {
      (button as HTMLButtonElement | null)?.click();
    }
  }

  // ?ui=maps|setup|settings opens a dialog on load, so any screen can be
  // reproduced from a URL.
  const ui = initial.get('ui');
  if (saved && requested && requested !== saved.mapId && requested === startup?.id) {
    await openSetup(startup, true);
  } else if (ui === 'maps') { maps?.open(); }
  else if (ui === 'setup' && startup) await openSetup(startup);
  else if (ui === 'settings') settingsDialog.showModal();

  // Startup commands are one-shot. Reloading a configured battle resumes it.
  const cleanUrl = new URL(location.href);
  for (const key of ['new', 'select', 'to', 'build', 'do', 'repeat', 'tap', 'press', 'fog', 'ai', 'ui']) {
    cleanUrl.searchParams.delete(key);
  }
  history.replaceState(null, '', cleanUrl);
}

for (const modal of pauseDialogs) modal.addEventListener('close', () => { void maybeRunAI(); });
void main().then(() => { starting = false; void maybeRunAI(); }).catch(error => {
  console.error('Could not open game', error);
  if (index.length) setSceneLoading(false);
  titleEl.textContent = 'Game unavailable';
  statusEl.textContent = 'Connect and reload to download this map.';
});

// The first installation includes hundreds of images. Let players know when
// the worker has finished installing before they disconnect the device.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    const status = $('#offlineStatus');
    status.hidden = false;
    status.textContent = 'Preparing offline play. Stay connected until the download finishes.';
    const unavailable = () => {
      if (!navigator.serviceWorker.controller) status.textContent = 'Offline play unavailable. Reconnect and reload to try again.';
    };
    void navigator.serviceWorker.ready.then(() => {
      status.textContent = `Ready offline. Play the ${STARTER_MAPS.length} recommended maps or resume a save.`;
    });
    navigator.serviceWorker.register(asset('sw.js'), { scope: BASE }).then(registration => {
      const installing = registration?.installing;
      installing?.addEventListener('statechange', () => {
        if (installing.state === 'redundant' && !registration.active) unavailable();
      });
    }).catch(error => {
      unavailable();
      console.warn('service worker registration failed', error);
    });
  });
}
