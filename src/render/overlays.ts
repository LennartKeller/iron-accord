import { TILE_SIZE as T } from '../maps/scene.ts';
import { column } from '../ui/visuals.ts';
import type { MotionPoint as Tile } from './motion.ts';

export interface Highlight extends Tile {
  color: string;
  alpha?: number;
  /** A known input may remain selectable on unexplored ground. */
  selectable?: boolean;
  edge?: string;
  mark?: 'move' | 'ally' | 'target' | 'structure' | 'threat' | 'reach' | 'pick';
}

const ink = '#0a242d';
const gold = '#ffce50';
const crosshair = '#ff6747';

function stroke(ctx: CanvasRenderingContext2D, path: Path2D, colour: string, width: number) {
  ctx.strokeStyle = colour;
  ctx.lineWidth = width;
  ctx.stroke(path);
}

/** Draw the boundary of each connected region, keeping adjacent cells open. */
function outline(ctx: CanvasRenderingContext2D, tiles: Set<number>, colour: string, scale: number) {
  const path = new Path2D();
  for (const key of tiles) {
    const left = key % 4096 * T, top = Math.floor(key / 4096) * T;
    const right = left + T, bottom = top + T;
    if (!tiles.has(key - 4096)) { path.moveTo(left, top); path.lineTo(right, top); }
    if (!tiles.has(key + 4096)) { path.moveTo(left, bottom); path.lineTo(right, bottom); }
    if (!tiles.has(key - 1)) { path.moveTo(left, top); path.lineTo(left, bottom); }
    if (!tiles.has(key + 1)) { path.moveTo(right, top); path.lineTo(right, bottom); }
  }
  ctx.lineCap = 'square';
  const w = Math.max(2 / scale, .8);
  stroke(ctx, path, ink, w * 2.2);
  stroke(ctx, path, colour, w);
}

/** Hatching means in range right now. A plain wash means after moving. */
function hatch(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number) {
  const path = new Path2D();
  for (let d = 4; d < T * 2; d += 4) {
    path.moveTo(x + Math.max(0, d - T), y + Math.min(T, d));
    path.lineTo(x + Math.min(T, d), y + Math.max(0, d - T));
  }
  stroke(ctx, path, '#912416ba', Math.max(1 / scale, .7));
}

/** The first pass is under the units. Only legal inputs are repeated over shroud. */
export function drawHighlights(
  ctx: CanvasRenderingContext2D, highlights: Highlight[], scale: number,
  world?: { width: number; height: number },
) {
  if (!highlights.length) return;
  ctx.save();
  const regions = new Map<string, Set<number>>();
  if (world && highlights.some(h => h.mark === 'move')) {
    const outside = new Path2D();
    outside.rect(0, 0, world.width * T, world.height * T);
    for (const tile of highlights) outside.rect(tile.x * T, tile.y * T, T, T);
    ctx.fillStyle = '#101f2c3e';
    ctx.fill(outside, 'evenodd');
  }

  for (const tile of highlights) {
    const x = tile.x * T, y = tile.y * T;
    ctx.globalAlpha = tile.alpha ?? .45;
    ctx.fillStyle = tile.color;
    ctx.fillRect(x, y, T, T);
    ctx.globalAlpha = 1;
    if (tile.mark === 'move' || tile.mark === 'ally') {
      ctx.strokeStyle = '#00384144';
      ctx.lineWidth = 1 / scale;
      ctx.strokeRect(x, y, T, T);
      if (tile.mark === 'move') {
        ctx.fillStyle = '#083f45aa';
        ctx.fillRect(x + 7.25, y + 7.25, 1.5, 1.5);
      }
    } else if (tile.mark === 'threat') hatch(ctx, x, y, scale);
    if (!tile.edge) continue;
    let tiles = regions.get(tile.edge);
    if (!tiles) regions.set(tile.edge, tiles = new Set());
    tiles.add(tile.y * 4096 + tile.x);
  }
  for (const [colour, tiles] of regions) outline(ctx, tiles, colour, scale);
  ctx.restore();
}

function brackets(ctx: CanvasRenderingContext2D, tile: Tile, colour: string, scale: number, aim = false) {
  const w = Math.max(.85, Math.min(1.7, 3 / scale));
  const arm = T / 2 - w * .6;
  ctx.save();
  ctx.translate((tile.x + .5) * T, (tile.y + .5) * T);
  ctx.lineCap = 'square';
  const corner = new Path2D();
  corner.moveTo(-arm, arm * .45);
  corner.lineTo(-arm, arm);
  corner.lineTo(-arm * .45, arm);
  if (aim) { corner.moveTo(0, arm + 1); corner.lineTo(0, arm - 1.6); }
  for (let i = 0; i < 4; i++) {
    stroke(ctx, corner, ink, w * 2);
    stroke(ctx, corner, colour, w);
    ctx.rotate(Math.PI / 2);
  }
  ctx.restore();
}

/** The shaft starts at the edge of the unit and stops short of the arrowhead. */
export function drawRoute(ctx: CanvasRenderingContext2D, path: readonly Tile[], scale: number) {
  if (path.length < 2) return;
  const [start, next] = path;
  const end = path[path.length - 1], previous = path[path.length - 2];
  const shaft = new Path2D();
  shaft.moveTo((start.x + .5 + (next.x - start.x) * .45) * T, (start.y + .5 + (next.y - start.y) * .45) * T);
  for (let i = 1; i < path.length - 1; i++) shaft.lineTo((path[i].x + .5) * T, (path[i].y + .5) * T);
  const x = (end.x + .5) * T, y = (end.y + .5) * T;
  shaft.lineTo(x - (end.x - previous.x) * 2, y - (end.y - previous.y) * 2);
  ctx.save();
  const w = Math.max(1.5, Math.min(2.8, 5 / scale));
  stroke(ctx, shaft, ink, w * 1.85);
  stroke(ctx, shaft, gold, w);
  ctx.translate(x, y);
  ctx.rotate(Math.atan2(end.y - previous.y, end.x - previous.x));
  const head = new Path2D();
  head.moveTo(3.9, 0);
  head.lineTo(-2.8, -4.1);
  head.lineTo(-2.8, 4.1);
  head.closePath();
  stroke(ctx, head, ink, 2);
  ctx.fillStyle = gold;
  ctx.fill(head);
  ctx.restore();
}

export function drawSelection(
  ctx: CanvasRenderingContext2D, selected: Tile | null, path: readonly Tile[],
  highlights: Highlight[], scale: number, visible: (p: Tile) => boolean,
) {
  let aimed = false;
  for (const tile of highlights) {
    if (tile.mark !== 'target' && tile.mark !== 'structure' && tile.mark !== 'pick') continue;
    if (!tile.selectable && !visible(tile)) continue;
    if (selected?.x === tile.x && selected.y === tile.y) aimed = true;
    brackets(ctx, tile, tile.mark === 'target' ? crosshair : gold, scale, tile.mark !== 'pick');
  }
  if (path.length > 1) brackets(ctx, path[0], gold, scale);
  else if (selected && !aimed) brackets(ctx, selected, gold, scale);
}

/** A spent marker stays distinct from the health and supply icons along the bottom edge. */
export function drawSpent(ctx: CanvasRenderingContext2D, tile: Tile) {
  ctx.save();
  ctx.translate(tile.x * T + .45, tile.y * T + .45);
  ctx.fillStyle = ink;
  ctx.fillRect(0, 0, 5.75, 5.75);
  const check = new Path2D();
  check.moveTo(1, 2.6);
  check.lineTo(2.35, 4.15);
  check.lineTo(4.85, 1.3);
  stroke(ctx, check, '#fff5ce', .95);
  ctx.restore();
}

/** Fixed-size labels only where there is room outside the playing area. */
export function drawFrame(
  ctx: CanvasRenderingContext2D, origin: Tile, width: number, height: number, scale: number,
) {
  const step = T * scale;
  const { x, y } = origin;
  const w = step * width, h = step * height;
  ctx.save();
  ctx.strokeStyle = '#48606a';
  ctx.lineWidth = 2;
  ctx.strokeRect(x - 1, y - 1, w + 2, h + 2);
  ctx.fillStyle = '#9fb8c1';
  ctx.font = 'bold 11px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (y >= 18 && step >= 22) {
    for (let i = 0; i < width; i++) ctx.fillText(column(i), x + (i + .5) * step, y - 11);
  }
  if (x >= 23 && step >= 18) {
    for (let i = 0; i < height; i++) ctx.fillText(String(i + 1), x - 13, y + (i + .5) * step);
  }
  for (const left of [x - 3, x + w + 3]) for (const top of [y - 3, y + h + 3]) {
    ctx.fillRect(left, top, left < x ? 12 : -12, top < y ? 2 : -2);
    ctx.fillRect(left, top, left < x ? 2 : -2, top < y ? 12 : -12);
  }
  ctx.restore();
}

/** Opaque texture has no dependence on the terrain, buildings or units underneath. */
export function shroudTexture() {
  const cell = document.createElement('canvas');
  cell.width = cell.height = 64;
  const ctx = cell.getContext('2d')!;
  ctx.fillStyle = '#19323f';
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = '#203b48';
  for (let y = 0; y < 64; y++) {
    for (let x = 7 - y % 8; x < 64; x += 8) ctx.fillRect(x, y, 1, 1);
  }
  ctx.fillStyle = '#2c4958';
  ctx.fillRect(0, 0, 64, 1);
  ctx.fillRect(0, 0, 1, 64);
  ctx.fillStyle = '#47616c';
  ctx.fillRect(0, 0, 6, 1);
  ctx.fillRect(0, 0, 1, 6);
  return cell;
}
