import { TILE_SIZE as T } from '../maps/scene.ts';
import type { Camera } from './camera.ts';
import { sampleRoute, type MotionPoint as Point } from './motion.ts';

type Context = CanvasRenderingContext2D;
export type Trail = 'wake' | 'dust';

const clamp = (n: number) => Math.max(0, Math.min(1, n));

/** Flight time in presentation milliseconds, bounded for long-range fire. */
export function flightTime(from: Point, to: Point) {
  return Math.min(385, 155 + Math.hypot(to.x - from.x, to.y - from.y) * 39);
}

/** World pixel position. Direct fire is flat, longer shots follow a ballistic arc. */
export function projectile(from: Point, to: Point, progress: number) {
  const t = clamp(progress);
  const x = (from.x + .5 + (to.x - from.x) * t) * T;
  const y = (from.y + .5 + (to.y - from.y) * t) * T;
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const lift = Math.min(26, Math.max(0, distance - 1) * 3, Math.min(from.y, to.y) * T + 5);
  return { x, y: y - 4 * lift * t * (1 - t) };
}

function dot(ctx: Context, x: number, y: number, size: number, colour: string) {
  ctx.fillStyle = colour;
  ctx.fillRect(Math.round(x - size / 2), Math.round(y - size / 2), size, size);
}

/** Stepped edges keep smoke and flame in the board's pixel grid. */
function puff(ctx: Context, x: number, y: number, radius: number, colour: string) {
  const r = Math.max(1, Math.round(radius));
  ctx.fillStyle = colour;
  for (let row = 0; row < r; row++) {
    const half = Math.round(Math.sqrt(r * r - (row + .5) ** 2));
    ctx.fillRect(Math.round(x) - half, Math.round(y) + row, 2 * half, 1);
    ctx.fillRect(Math.round(x) - half, Math.round(y) - row - 1, 2 * half, 1);
  }
}

function spark(ctx: Context, x: number, y: number, radius: number) {
  const r = Math.round(radius);
  ctx.fillStyle = '#ff852c';
  ctx.fillRect(x - r, y - 1, 2 * r, 2);
  ctx.fillRect(x - 1, y - r, 2, 2 * r);
  puff(ctx, x, y, r * .55, '#ffe651');
  puff(ctx, x, y, r * .33, '#fff9dd');
}

/** Fixed samples keep trails identical at different frame rates, without using battle RNG. */
export function drawProjectile(ctx: Context, from: Point, to: Point, progress: number) {
  const age = clamp(progress);
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const muzzle = Math.min(.38, .36 / Math.max(distance, .1));
  if (age < .52) {
    const { x, y } = projectile(from, to, muzzle);
    spark(ctx, Math.round(x), Math.round(y), (1 - age / .52) * 5 + 1);
  }
  const p = muzzle + (1 - muzzle) * age;
  const tail = Math.min(.36, 1 / Math.max(1, distance));
  ctx.save();
  for (let n = 8; n >= 1; n--) {
    const t = p - n / 8 * tail;
    if (t <= muzzle) continue;
    const { x, y } = projectile(from, to, t);
    ctx.globalAlpha = 1 - n / 10;
    dot(ctx, x, y, n > 4 ? 1 : 2, n > 4 ? '#ff7430' : '#ffda42');
  }
  ctx.restore();
  const head = projectile(from, to, p);
  dot(ctx, head.x, head.y, 3, '#4d260f');
  dot(ctx, head.x, head.y, 2, '#fff5a8');
}

/** A stepped fireball, sparks with gravity, then small billows that drift up. */
export function drawExplosion(ctx: Context, point: Point, progress: number) {
  ctx.save();
  ctx.translate((point.x + .5) * T, (point.y + .5) * T);
  if (progress < .54) {
    const burst = Math.sin(Math.PI * Math.pow(progress / .54, .7));
    const r = Math.round(2 + 5 * burst);
    puff(ctx, 0, 0, r + 1, '#a63b24');
    for (let n = 0; n < 6; n++) {
      const a = (n + .38) * Math.PI / 3;
      const x = Math.cos(a) * r, y = Math.sin(a) * r - progress * 5;
      puff(ctx, x, y, r * .48 + n % 2, '#c84420');
      puff(ctx, x, y - 1, r * .44, '#ff8128');
    }
    puff(ctx, 0, -1, r, '#ffb338');
    puff(ctx, 0, -2, r * .7, '#fff072');
    spark(ctx, 0, 0, r + 3);
  }
  const smoke = clamp((progress - .18) / .82);
  if (smoke > 0) {
    ctx.globalAlpha = Math.sin(Math.PI * Math.sqrt(smoke)) * .88;
    for (let n = 0; n < 5; n++) {
      const x = (n - 2) * (1.2 + smoke) + 2 * smoke;
      const y = -smoke * (10 + n % 3 * 3) + n % 2 * 3;
      const size = Math.round(4 + 3 * smoke);
      puff(ctx, x, y, size * .6, '#36414e');
      puff(ctx, x, y - 1, size * .42, n % 2 ? '#82929d' : '#566575');
    }
  }
  ctx.globalAlpha = clamp((.85 - progress) * 3);
  for (let n = 0; n < 10; n++) {
    const speed = 13 + n % 3 * 4;
    const x = Math.cos(n * 2.4) * speed * progress;
    const y = (Math.sin(n * 2.4) * speed - 10) * progress + 18 * progress ** 2;
    dot(ctx, x, y, n % 3 ? 1 : 2, n % 2 ? '#ffce43' : '#fa6925');
  }
  ctx.restore();
}

/** The flag rises from the captured property, with the new owner's colour. */
export function drawFlag(ctx: Context, tile: Point, progress: number, colour: string) {
  ctx.save();
  ctx.translate(tile.x * T + 4, tile.y * T + 14);
  ctx.globalAlpha = clamp((1 - progress) * 5);
  const height = Math.round(6 + 13 * (1 - (1 - clamp(progress * 2.4)) ** 2));
  ctx.fillStyle = '#12262d';
  ctx.fillRect(-1, -height - 1, 3, height + 1);
  ctx.fillStyle = '#fff4c9';
  ctx.fillRect(0, -height, 1, height);
  for (let n = 1; n <= 10; n++) {
    const wave = Math.round(Math.sin(n * .65 - progress * 12) * n / 7);
    ctx.fillStyle = '#12262d';
    ctx.fillRect(n, -height + wave - 1, 1, 9);
    ctx.fillStyle = colour;
    ctx.fillRect(n, -height + wave, 1, 7);
    if (n <= 5 && n >= 3) {
      ctx.fillStyle = '#fff8de';
      ctx.fillRect(n, -height + wave + (n === 4 ? 2 : 3), 1, n === 4 ? 3 : 1);
    }
  }
  ctx.restore();
}

/** Follow the route around bends, even when several frames are skipped. */
export function drawTrail(ctx: Context, path: Point[], progress: number, trail: Trail) {
  ctx.save();
  const steps = path.length - 1;
  for (let i = 9; i >= 0; i--) {
    const behind = .29 + i * .108;
    if (progress * steps < behind) continue;
    const sample = sampleRoute(path, progress - behind / steps);
    if (!sample) continue;
    const { from, to, position } = sample;
    const x = (position.x + .5) * T, y = (position.y + .68) * T;
    const sideX = to.y - from.y, sideY = from.x - to.x;
    ctx.globalAlpha = (1 - i / 11) * Math.min(1, (1 - progress) * 9);
    if (trail === 'wake') {
      const spread = 3 + i * .49;
      for (const sign of [-1, 1]) {
        dot(ctx, x + sign * spread * sideX, y + sign * spread * sideY, 2, i % 3 ? '#dffeff' : '#7bdef6');
      }
    } else {
      const side = i % 2 ? 2.6 : -2;
      const dx = x + side * sideX, dy = y + side * sideY - i * .35;
      puff(ctx, dx, dy, 1.4 + i % 3 * .55, '#8e643c');
      puff(ctx, dx, dy - 1, 1 + i % 3 * .55, i % 2 ? '#ffe4a3' : '#d4ae71');
    }
  }
  ctx.restore();
}

export interface BoardLabel extends Point {
  text: string;
  color: string;
  progress?: number;
}

/** Lay out at screen scale so adjacent counterattacks are readable even when zoomed out. */
export function drawLabels(ctx: Context, camera: Camera, width: number, height: number, labels: BoardLabel[]) {
  ctx.save();
  ctx.font = '800 13px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const placed: Array<{ x: number; y: number; half: number }> = [];
  const radius = camera.scale * T / 2;
  const anchors = labels.map(p => {
    const { x, y } = camera.worldToScreen((p.x + .5) * T, (p.y + .5) * T);
    // At full height the flag waves up to seven pixels above the tile.
    // Reserve its full envelope so the caption doesn't bob with the fabric.
    const flag = p.text.startsWith('CAPTURE') ? 8 * camera.scale : 0;
    return { x, y, top: y - radius - flag, bottom: y + radius };
  });
  for (const [index, label] of labels.entries()) {
    const { x, y, top, bottom } = anchors[index];
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    const progress = label.progress ?? 0;
    const half = Math.ceil(ctx.measureText(label.text).width / 2) + 7;
    const cx = Math.round(Math.max(half + 2, Math.min(width - half - 2, x)));
    let cy = 0, best = Infinity;
    // Alternate above and below before stacking. In a vertical exchange the
    // receiving unit's label should never cover its attacker or vice versa.
    for (let i = 0; i < (placed.length + 2) * 2; i++) {
      const by = 14 + Math.floor(i / 2) * 24 + progress * 12;
      const proposed = Math.round(Math.max(12, Math.min(height - 12, i % 2 ? bottom + by : top - by)));
      const score = placed.filter(p => Math.abs(cx - p.x) < half + p.half + 2 && Math.abs(proposed - p.y) < 23).length * 2
        + anchors.filter(p => Math.abs(cx - p.x) < half + radius && proposed + 11 > p.top && proposed - 11 < p.bottom).length;
      if (score < best) { best = score; cy = proposed; }
      if (!score) break;
    }
    placed.push({ x: cx, y: cy, half });
    ctx.globalAlpha = clamp((1 - progress) * 3);
    const damage = label.text.endsWith(' HP');
    ctx.fillStyle = '#09161e';
    ctx.fillRect(cx - half - 1, cy - 11, 2 * half + 2, 22);
    ctx.fillStyle = damage ? '#932f28' : '#173c3f';
    ctx.fillRect(cx - half, cy - 10, 2 * half, 20);
    ctx.fillStyle = label.color;
    ctx.fillRect(cx - half, cy + 9, 2 * half, 1);
    ctx.fillStyle = damage ? '#fff7ed' : label.color;
    ctx.fillText(label.text, cx, cy);
  }
  ctx.restore();
}
