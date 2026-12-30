import type { Scene } from '../src/maps/scene.ts';
import type { SceneRenderer } from '../src/render/renderer.ts';
import { drawOverview, drawOverviewMarks, overviewCell } from '../src/ui/minimap.ts';
import { centreOn } from '../src/ui/turn-focus.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** The canvas is the entire visible board area. Resizing the order dock,
 * rotating a phone and toggling the sidebar all change that area. */
export function battlefield(canvas: HTMLCanvasElement, renderer: SceneRenderer, render: () => void) {
  const { camera } = renderer;
  const mini = $<HTMLCanvasElement>('minimap');
  let mode: 'play' | 'fit' | 'manual' = 'play';
  let dragging = false;

  function fit(next: 'play' | 'fit' = 'play') {
    mode = next;
    const { worldWidth, worldHeight } = renderer;
    if (!worldWidth || !worldHeight) return;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    // Small starter maps can fit on a phone. Keep larger maps thumb-sized
    // initially, with an explicit Fit command for the full overview.
    const compact = worldWidth <= 160 && worldHeight <= 160 && Math.min(w, h) < 440;
    const padding = compact ? 10 : w >= 720 ? 44 : 24;
    camera.minScale = Math.max(.1, Math.min(1, (w - padding) / worldWidth, (h - padding) / worldHeight));
    // At 320px high in landscape the header leaves 272px. A ten-row
    // starter board still fits with 26px targets and no minimap.
    camera.minFitScale = next === 'fit' ? camera.minScale : compact ? 26 / 16 : 40 / 16;
    camera.fit(worldWidth, worldHeight, padding);
    render();
  }

  function resize() {
    const { worldWidth, worldHeight, selected } = renderer;
    const { x, y } = camera;
    renderer.resize();
    if (mode !== 'manual' && worldWidth && worldHeight) {
      fit(mode);
      camera.x = x;
      camera.y = y;
    }
    camera.clampTo(worldWidth, worldHeight);
    if (selected && !camera.shows(selected.x * 16 + 8, selected.y * 16 + 8, 8)) {
      centreOn(camera, selected, worldWidth / 16, worldHeight / 16);
    }
    render();
  }

  function zoom(factor: number) {
    mode = 'manual';
    camera.zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, factor);
    render();
  }
  $('zoomIn').onclick = () => zoom(1.25);
  $('zoomOut').onclick = () => zoom(.8);
  $('fit').onclick = () => fit('fit');
  new ResizeObserver(resize).observe(canvas);

  // Only rebuild the raster when board art or visibility changes. Panning,
  // idle animation and combat effects just move the white viewport outline.
  let previous: Scene | null = null;
  let previousUnits: SceneRenderer['liveUnits'] = null;
  let previousBuildings: SceneRenderer['liveBuildings'] = null;
  let cell = 1;
  const terrain = document.createElement('canvas');
  const overview = document.createElement('canvas');

  function update(scene: Scene) {
    if (scene !== previous) {
      cell = Math.max(2, Math.floor(overviewCell(scene, 132, 100)));
      mini.width = overview.width = terrain.width = scene.width * cell;
      mini.height = overview.height = terrain.height = scene.height * cell;
      drawOverview(terrain.getContext('2d')!, scene, cell, { buildings: [], units: [] });
    } else if (renderer.liveUnits === previousUnits && renderer.liveBuildings === previousBuildings) return;
    previous = scene;
    previousUnits = renderer.liveUnits;
    previousBuildings = renderer.liveBuildings;
    const ctx = overview.getContext('2d')!;
    ctx.drawImage(terrain, 0, 0);
    drawOverviewMarks(ctx, scene, cell, {
      buildings: renderer.liveBuildings ?? scene.buildings, units: renderer.liveUnits ?? scene.units,
    }, renderer.fog);
  }

  /** Don't block the selected tile or strand units underneath the overview
   * at a map edge where the player can't pan any further. */
  function place(width: number, height: number, controls?: DOMRect) {
    if (dragging) return;
    const w = mini.offsetWidth + 16, h = mini.offsetHeight + 16;
    const r = 8 * camera.scale;
    const score = (left: boolean, bottom: boolean) => {
      const covered = (p: { x: number; y: number }) => {
        const { x, y } = camera.worldToScreen(p.x * 16 + 8, p.y * 16 + 8);
        const dx = left ? x : width - x, dy = bottom ? height - y : y;
        return dx > -r && dy > -r && dx < w + r && dy < h + r;
      };
      if (renderer.selected && covered(renderer.selected)) return 1000;
      const path = renderer.path.at(-1);
      if (path && covered(path)) return 500;
      if (controls && (left ? controls.left < w : controls.right > width - w)
        && (bottom ? controls.bottom > height - h : controls.top < h)) return 250;
      return renderer.highlights.filter(t => (t.mark === 'target' || t.mark === 'structure') && covered(t)).length * 10
        + (renderer.liveUnits?.filter(covered).length ?? 0);
    };
    const corners = [[false, false], [true, false], [false, true], [true, true]];
    let best = corners[0], cost = Infinity;
    for (const [left, bottom] of corners) {
      const value = score(left, bottom);
      if (value < cost) { cost = value; best = [left, bottom]; }
      if (!cost) break;
    }
    mini.classList.toggle('left', best[0]);
    mini.classList.toggle('bottom', best[1]);
  }

  function drawMinimap(loading: boolean, controls?: DOMRect) {
    const { scene, worldWidth, worldHeight } = renderer;
    const width = canvas.clientWidth, height = canvas.clientHeight;
    mini.hidden = loading || !scene || (worldWidth * camera.scale <= width + 1 && worldHeight * camera.scale <= height + 1);
    if (mini.hidden || !scene) return;
    update(scene);
    place(width, height, controls);
    const ctx = mini.getContext('2d')!;
    ctx.drawImage(overview, 0, 0);
    const topLeft = camera.screenToWorld(0, 0);
    const bottomRight = camera.screenToWorld(width, height);
    const k = cell / 16;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(Math.max(.75, topLeft.x * k), Math.max(.75, topLeft.y * k),
      Math.min(mini.width - 1.5, (bottomRight.x - topLeft.x) * k),
      Math.min(mini.height - 1.5, (bottomRight.y - topLeft.y) * k));
  }

  function jump(event: PointerEvent) {
    const rect = mini.getBoundingClientRect();
    mode = 'manual';
    camera.x = (event.clientX - rect.left) / rect.width * renderer.worldWidth;
    camera.y = (event.clientY - rect.top) / rect.height * renderer.worldHeight;
    render();
  }
  mini.onpointerdown = event => {
    mini.setPointerCapture(event.pointerId);
    dragging = true;
    jump(event);
    event.preventDefault();
  };
  mini.onpointermove = event => { if (dragging && mini.hasPointerCapture(event.pointerId)) jump(event); };
  mini.onlostpointercapture = () => { dragging = false; render(); };

  return { fit, resize, drawMinimap, manual() { mode = 'manual'; } };
}
