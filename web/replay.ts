import { bootstrapBrowser, type BrowserBoot } from '../src/game/bootstrap.browser.ts';
import { gameMapFromScene } from '../src/game/fromscene.ts';
import { Game } from '../src/game/game.ts';
import { ReplayCursor } from '../src/game/history.ts';
import { requireSaveScripts, type SavedGame } from '../src/game/save.ts';
import { GameEnums } from '../src/host/index.ts';
import { PointerControls } from '../src/input/pointer.ts';
import { boardView } from '../src/render/board.ts';
import { SceneRenderer } from '../src/render/renderer.ts';
import type { SpriteStore } from '../src/render/sprites.ts';
import { animateFeedback, captureFeedback } from '../src/ui/action-feedback.ts';
import { replayOrder, replaySeat } from '../src/ui/replay-orders.ts';
import { displayName } from '../src/ui/display-name.ts';
import { centreOn } from '../src/ui/turn-focus.ts';
import { downloadReplay } from './library.ts';
import { showResults } from './results.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const dialog = $<HTMLDialogElement>('replay');
const canvas = $<HTMLCanvasElement>('replayCanvas');
const slider = $<HTMLInputElement>('replaySeek');
const view = $<HTMLSelectElement>('replayView');
const speed = $<HTMLSelectElement>('replaySpeed');
const play = $<HTMLButtonElement>('replayPlay');
const message = $('replayMessage');
const controls = dialog.querySelectorAll<HTMLButtonElement>('.replay-controls button, #replayFit, #replayResults');
const summary = $<HTMLDialogElement>('summary');

/** Only the cache of decoded sprite images is shared with the playing board. */
export function replayViewer(sprites: SpriteStore, scriptURL: string) {
  const renderer = new SceneRenderer(canvas, sprites);
  const syncBoard = boardView(renderer, sprites);
  const camera = renderer.camera;
  camera.minFitScale = camera.minScale = 0.1;
  // Keep the in-flight bootstrap when the viewer closes during its first
  // download. A second open can reuse the same script sandbox and RNG.
  let loading: Promise<BrowserBoot> | undefined;
  const scripts = () => loading ??= bootstrapBrowser(scriptURL).catch(error => {
    loading = undefined;
    throw error;
  });
  let boot: BrowserBoot | undefined;
  let recording: SavedGame | null = null;
  let cursor: ReplayCursor | null = null;
  let generation = 0;
  let playing = false;
  let timer: number | undefined;
  let queued = false;
  let busy = false;

  function render() {
    if (queued || !cursor || !dialog.open) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      if (!cursor || !dialog.open) return;
      camera.clampTo(renderer.worldWidth, renderer.worldHeight);
      renderer.render();
      if (renderer.isAnimating) render();
    });
  }
  renderer.onSpriteReady = render;

  function fit() {
    camera.fit(renderer.worldWidth, renderer.worldHeight);
    render();
  }

  new ResizeObserver(() => {
    if (!cursor || !dialog.open) return;
    renderer.resize();
    fit();
  }).observe(canvas);

  function viewer(game: Game) {
    if (view.value === 'all') return null;
    return view.value === 'active' ? game.currentPlayer : game.map.players[Number(view.value)];
  }

  new PointerControls(canvas, camera, {
    onChange: render,
    onTap(x, y) {
      if (!cursor || busy) return;
      pause();
      const p = renderer.tileAt(x, y);
      if (!p) return;
      const { game } = cursor;
      const label = (id: string) => displayName(id, game.registry);
      const seat = viewer(game);
      const tile = game.map.getTerrain(p.x, p.y);
      const unit = renderer.liveUnits?.find(u => u.x === p.x && u.y === p.y);
      const building = tile.getBuilding();
      const unknown = seat?.getFieldVisibleType(p.x, p.y) === GameEnums.VisionType_Shrouded;
      const lines = unknown ? ['Unexplored'] : [
        unit && 'P' + (unit.owner + 1) + ' ' + label(unit.id) + ' · ' + (unit.badges?.hp ?? 10) + ' HP',
        building && label(building.getBuildingID()), label(tile.getTerrainID()),
      ];
      $('replayOrder').textContent = [p.x + 1 + ', ' + (p.y + 1), ...lines].filter(Boolean).join(' · ');
      renderer.selected = p;
      render();
    },
  });

  function pause() {
    playing = false;
    window.clearTimeout(timer);
    play.textContent = 'Play';
  }

  function enable(enabled: boolean) {
    controls.forEach(button => button.disabled = !enabled);
    speed.disabled = slider.disabled = !enabled;
    view.disabled = !enabled || view.options.length < 2;
  }

  function failed(error: unknown) {
    pause();
    busy = false;
    enable(false);
    cursor = null;
    message.hidden = false;
    canvas.style.visibility = 'hidden';
    message.textContent = 'Could not play this recording. It may require a different version of the game.';
    console.warn('Replay unavailable', error);
  }

  /** New scrubs and closing the dialog supersede an in-flight long seek. */
  async function seek(target: number) {
    if (!cursor || !recording || !boot || !dialog.open) return;
    const token = ++generation;
    const { game, length } = cursor;
    const { scene } = recording;
    const action = cursor.history.events[cursor.index]?.action;
    const step = !busy && target === cursor.index + 1 && action && action.kind !== 'endTurn';
    const actor = action?.kind === 'unit' ? game.map.getUnitByUid(action.uid) : null;
    const feedback = step ? captureFeedback(game, renderer.liveUnits ?? [], actor,
      action.kind === 'unit' ? action.to : null) : null;
    busy = true;
    renderer.clearAnimations();
    renderer.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    renderer.durationScale = 0.65 / Number(speed.value);
    try {
      while (!cursor.seek(target, 48)) {
        message.textContent = 'Seeking… ' + cursor.index.toLocaleString() + ' / ' + target.toLocaleString();
        message.hidden = false;
        await new Promise(resolve => setTimeout(resolve, 0));
        if (token !== generation || !dialog.open) return;
      }
      const seat = viewer(game);
      const { event, index } = cursor;
      syncBoard(game, scene, boot.rng, seat);
      if (feedback) animateFeedback(game, renderer, seat, feedback());
      const { text, point } = event ? replayOrder(game, event, seat) : {
        text: cursor.history.partial ? 'Start of recording' : 'Opening position', point: undefined,
      };
      renderer.selected = point ?? null;
      if (point && !camera.shows(point.x * 16 + 8, point.y * 16 + 8, 24)) {
        centreOn(camera, point, scene.width, scene.height);
      }
      $('replayDay').textContent = 'Day ' + game.day + ' · P' + (game.currentPlayerIndex + 1);
      $('replayOrder').textContent = text;
      $('replayCount').textContent = index.toLocaleString() + ' / ' + length.toLocaleString();
      slider.value = String(index);
      $<HTMLButtonElement>('prevOrder').disabled = $<HTMLButtonElement>('prevTurn').disabled = !index;
      $<HTMLButtonElement>('nextOrder').disabled = $<HTMLButtonElement>('nextTurn').disabled = index === length;
      message.hidden = true;
      busy = false;
      renderer.render();
      canvas.style.visibility = 'visible';
      render();
      if (index === length) pause();
      if (playing) schedule();
    } catch (error) { failed(error); }
  }

  function schedule() {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (cursor && playing) void seek(cursor.index + 1);
    }, 1100 / Number(speed.value));
  }
  function toggle() {
    if (!cursor || busy) return;
    if (playing) return pause();
    playing = true;
    play.textContent = 'Pause';
    void seek(cursor.index === cursor.length ? 0 : cursor.index + 1);
  }
  function skip(direction: -1 | 1, turn: boolean) {
    if (!cursor) return;
    pause();
    void seek(turn ? cursor.turn(direction) : cursor.index + direction);
  }

  play.onclick = toggle;
  slider.oninput = () => { pause(); void seek(slider.valueAsNumber); };
  speed.onchange = () => { if (playing && !busy) schedule(); };
  view.onchange = () => { pause(); if (cursor) void seek(slider.valueAsNumber); };
  $('prevTurn').onclick = () => skip(-1, true);
  $('prevOrder').onclick = () => skip(-1, false);
  $('nextOrder').onclick = () => skip(1, false);
  $('nextTurn').onclick = () => skip(1, true);
  $('replayFit').onclick = fit;
  $('replayResults').onclick = () => {
    if (!recording || !cursor || summary.open) return;
    pause();
    showResults(recording, (_, index = 0) => {
      summary.close();
      void seek(index);
    }, cursor.game.registry);
  };
  $('replayClose').onclick = () => dialog.close();
  $('replayDownload').onclick = () => { if (recording) downloadReplay(recording); };
  dialog.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.target instanceof HTMLSelectElement) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      skip(event.key === 'ArrowRight' ? 1 : -1, event.shiftKey);
    } else if (event.code === 'Space' && !event.repeat && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      toggle();
    }
  });
  dialog.addEventListener('close', () => {
    ++generation;
    pause();
    cursor = recording = null;
    renderer.clearAnimations();
  });

  async function open(save: SavedGame, index = 0) {
    if (!save.history?.events.length || dialog.open) return;
    const token = ++generation;
    const { history, scene, config } = save;
    const lock = replaySeat(save);
    view.replaceChildren();
    if (lock === null) {
      view.add(new Option('All players', 'all'));
      view.add(new Option('Acting player', 'active'));
    }
    scene.players.forEach((_, i) => {
      if (lock === null || lock === i) view.add(new Option('Player ' + (i + 1), String(i)));
    });
    recording = save;
    busy = false;
    pause();
    enable(false);
    // Imported recordings have no library slot. Offer the same turning points
    // here unless the results are already open underneath this viewer.
    $('replayResults').hidden = !save.state.over || summary.open;
    $('replayTitle').textContent = 'Replay · ' + scene.name;
    $('replayDay').textContent = $('replayOrder').textContent = $('replayCount').textContent = '';
    message.hidden = false;
    message.textContent = 'Loading replay…';
    canvas.style.visibility = 'hidden';
    slider.max = String(history.events.length);
    slider.value = String(index);
    dialog.showModal();
    try {
      const loaded = await scripts();
      if (token !== generation || !dialog.open) return;
      boot = loaded;
      requireSaveScripts(boot.registry, save);
      const game = new Game(gameMapFromScene(scene, boot.registry, config), boot.registry, boot.animations, {
        victoryRules: config.victoryRules,
        resume: { currentPlayer: history.initial.currentPlayerIndex, day: history.initial.day },
      });
      await renderer.load(scene);
      if (token !== generation || !dialog.open) return;
      cursor = new ReplayCursor(game, boot.rng, history);
      enable(true);
      await seek(index);
      if (token + 1 === generation) play.focus({ preventScroll: true });
    } catch (error) { if (token === generation) failed(error); }
  }
  return { open };
}
