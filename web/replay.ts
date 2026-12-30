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
import { pausedLabels, type Perspective } from '../src/ui/replay-timeline.ts';
import { address } from '../src/ui/visuals.ts';
import { displayName } from '../src/ui/display-name.ts';
import { centreOn } from '../src/ui/turn-focus.ts';
import { downloadReplay } from './library.ts';
import { showResults } from './results.ts';
import { replayTimeline } from './timeline.ts';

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
export function replayViewer(sprites: SpriteStore, scriptURL: string, reducedMotion: () => boolean) {
  const renderer = new SceneRenderer(canvas, sprites);
  renderer.showFrame = true;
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
  const timeline = replayTimeline(order => { pause(); void seek(order); }, pause);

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
    renderer.resize();
    camera.fit(renderer.worldWidth, renderer.worldHeight, canvas.clientWidth >= 700 ? 44 : 12);
    render();
  }

  new ResizeObserver(() => {
    if (!cursor || !dialog.open) return;
    fit();
  }).observe(canvas);

  function perspective(): Perspective {
    return view.value === 'all' || view.value === 'active' ? view.value : Number(view.value);
  }
  function viewer(game: Game) {
    const seat = perspective();
    if (seat === 'all') return null;
    return seat === 'active' ? game.currentPlayer : game.map.players[seat];
  }
  function loadTimeline() {
    if (!cursor || !recording) return;
    timeline.load(cursor.history.events, recording.scene.players, cursor.game.registry, perspective());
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
      $('replayOrder').textContent = [address(p), ...lines].filter(Boolean).join(' · ');
      renderer.annotations = [];
      renderer.selected = p;
      render();
    },
  });

  function pause(finishAnimation = true) {
    playing = false;
    window.clearTimeout(timer);
    play.textContent = 'Play';
    if (cursor && !busy) {
      if (finishAnimation) renderer.clearAnimations();
      renderer.annotations = pausedLabels(cursor.event, perspective());
      render();
    }
  }

  function syncMotion() {
    if (!cursor || renderer.reducedMotion === reducedMotion()) return;
    renderer.reducedMotion = reducedMotion();
    renderer.clearAnimations();
    if (!playing && !busy) renderer.annotations = pausedLabels(cursor.event, perspective());
    render();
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
    timeline.reset();
    cursor = null;
    message.hidden = false;
    canvas.style.visibility = 'hidden';
    message.textContent = 'Could not play this recording. It may require a different version of the game.';
    console.warn('Replay unavailable', error);
  }

  /** New scrubs and closing the dialog supersede an in-flight long seek. */
  async function seek(target: number, animate = false) {
    if (!cursor || !recording || !boot || !dialog.open) return;
    timeline.closeDrawer();
    const token = ++generation;
    const { game, length } = cursor;
    const { scene } = recording;
    const action = cursor.history.events[cursor.index]?.action;
    const step = animate && !busy && target === cursor.index + 1 && action && action.kind !== 'endTurn';
    const actor = action?.kind === 'unit' ? game.map.getUnitByUid(action.uid) : null;
    const feedback = step ? captureFeedback(game, renderer.liveUnits ?? [], actor,
      action.kind === 'unit' ? action.to : action.kind === 'building' ? action.at : null, action, viewer(game)) : null;
    busy = true;
    renderer.clearAnimations();
    renderer.reducedMotion = reducedMotion();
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
      if (!playing) renderer.annotations = pausedLabels(event, perspective());
      if (point && !camera.shows(point.x * 16 + 8, point.y * 16 + 8, 24)) {
        centreOn(camera, point, scene.width, scene.height);
      }
      $('replayDay').textContent = 'Day ' + game.day + ' · P' + (game.currentPlayerIndex + 1);
      $('replayOrder').textContent = text;
      $('replayCount').textContent = index.toLocaleString() + ' / ' + length.toLocaleString();
      slider.value = String(index);
      slider.setAttribute('aria-valuetext', 'Order ' + index + ' of ' + length + ', day ' + game.day);
      timeline.select(index);
      $<HTMLButtonElement>('prevOrder').disabled = $<HTMLButtonElement>('prevTurn').disabled = !index;
      $<HTMLButtonElement>('nextOrder').disabled = $<HTMLButtonElement>('nextTurn').disabled = index === length;
      message.hidden = true;
      busy = false;
      renderer.render();
      canvas.style.visibility = 'visible';
      render();
      if (index === length) pause(false);
      if (playing) schedule();
    } catch (error) { failed(error); }
  }

  function schedule() {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (cursor && playing) void seek(cursor.index + 1, true);
    }, Math.max(renderer.remainingMs, 1100 / Number(speed.value)));
  }
  function toggle() {
    if (!cursor || busy) return;
    if (playing) return pause();
    playing = true;
    play.textContent = 'Pause';
    void seek(cursor.index === cursor.length ? 0 : cursor.index + 1, true);
  }
  function skip(direction: -1 | 1, turn: boolean) {
    if (!cursor) return;
    pause();
    void seek(turn ? cursor.turn(direction) : cursor.index + direction, !turn);
  }

  play.onclick = toggle;
  slider.oninput = () => { pause(); void seek(slider.valueAsNumber); };
  speed.onchange = () => { if (playing && !busy) schedule(); };
  view.onchange = () => { pause(); loadTimeline(); if (cursor) void seek(slider.valueAsNumber); };
  $('prevTurn').onclick = () => skip(-1, true);
  $('prevOrder').onclick = () => skip(-1, false);
  $('nextOrder').onclick = () => skip(1, false);
  $('nextTurn').onclick = () => skip(1, true);
  $('replayFit').onclick = () => { timeline.closeDrawer(); fit(); };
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
    timeline.reset();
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
      loadTimeline();
      fit();
      enable(true);
      await seek(index);
      if (token + 1 === generation) play.focus({ preventScroll: true });
    } catch (error) { if (token === generation) failed(error); }
  }
  return { open, syncMotion };
}
